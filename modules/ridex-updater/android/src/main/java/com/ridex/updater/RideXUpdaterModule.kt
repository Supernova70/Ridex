package com.ridex.updater

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

private const val TAG = "RideXUpdater"
private const val MAX_APK_BYTES = 250L * 1024L * 1024L
private const val MAX_REDIRECTS = 5
private const val CONNECT_TIMEOUT_MS = 15_000
private const val READ_TIMEOUT_MS = 30_000
private const val ACTION_INSTALL_RESULT = "com.ridex.companion.UPDATE_INSTALL_RESULT"

private val ALLOWED_DOWNLOAD_HOSTS = setOf(
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "github-releases.githubusercontent.com",
)

class RideXUpdaterModule : Module() {
  private val installInProgress = AtomicBoolean(false)
  private var installReceiver: BroadcastReceiver? = null

  override fun definition() = ModuleDefinition {
    Name("RideXUpdater")

    Function("getInstalledAppInfo") {
      val context = requireContext()
      val info = installedPackageInfo(context)
      mapOf(
        "packageName" to context.packageName,
        "versionName" to (info.versionName ?: "0.0.0"),
        "versionCode" to versionCode(info),
        "signerSha256" to signerSha256(info),
        "canRequestPackageInstalls" to canRequestPackageInstalls(context),
      )
    }

    Function("openInstallPermissionSettings") {
      val context = requireContext()
      val intent = Intent(
        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
        Uri.parse("package:${context.packageName}"),
      ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(intent)
    }

    AsyncFunction("downloadAndVerify") {
        url: String,
        expectedSha256: String,
        expectedSize: Long ->
      downloadAndVerify(url, expectedSha256, expectedSize)
    }

    AsyncFunction("installVerifiedApk") { path: String, promise: Promise ->
      installVerifiedApk(path, promise)
    }

    AsyncFunction("clearDownloadedUpdates") {
      val directory = updateDirectory(requireContext())
      directory.listFiles()?.forEach { file ->
        if (!file.delete()) Log.w(TAG, "Could not remove stale update file: ${file.name}")
      }
      Unit
    }

    OnDestroy {
      unregisterInstallReceiver()
    }
  }

  private fun requireContext(): Context =
    appContext.reactContext ?: throw IllegalStateException("Android context is unavailable")

  private fun downloadAndVerify(
    sourceUrl: String,
    expectedHashInput: String,
    expectedSize: Long,
  ): Map<String, Any> {
    val context = requireContext()
    val expectedHash = expectedHashInput
      .lowercase(Locale.US)
      .removePrefix("sha256:")
    require(expectedHash.matches(Regex("^[0-9a-f]{64}$"))) {
      "Release asset is missing a valid SHA-256 digest"
    }
    require(expectedSize in 1..MAX_APK_BYTES) { "Release asset size is invalid" }

    val directory = updateDirectory(context)
    directory.listFiles()?.forEach { stale ->
      if (!stale.delete()) Log.w(TAG, "Could not remove stale update file: ${stale.name}")
    }
    val partial = File(directory, "ridex-update.apk.part")
    val destination = File(directory, "ridex-update.apk")

    var connection: HttpURLConnection? = null
    try {
      connection = openValidatedConnection(sourceUrl)
      val declaredLength = connection.contentLengthLong
      require(declaredLength <= MAX_APK_BYTES) { "APK exceeds the download limit" }
      if (declaredLength >= 0) {
        require(declaredLength == expectedSize) { "GitHub asset size changed during download" }
      }

      val digest = MessageDigest.getInstance("SHA-256")
      var total = 0L
      connection.inputStream.use { input ->
        FileOutputStream(partial).use { output ->
          val buffer = ByteArray(64 * 1024)
          while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            total += count
            require(total <= MAX_APK_BYTES) { "APK exceeds the download limit" }
            digest.update(buffer, 0, count)
            output.write(buffer, 0, count)
          }
          output.fd.sync()
        }
      }
      require(total == expectedSize) { "Downloaded APK size does not match GitHub metadata" }
      val actualHash = digest.digest().toHex()
      require(actualHash == expectedHash) { "Downloaded APK SHA-256 does not match GitHub" }

      if (!partial.renameTo(destination)) {
        throw IllegalStateException("Could not finalize the downloaded APK")
      }
      val archive = validateArchive(context, destination)
      return mapOf(
        "path" to destination.absolutePath,
        "sha256" to actualHash,
        "size" to total,
        "packageName" to archive.packageName,
        "versionName" to (archive.versionName ?: "0.0.0"),
        "versionCode" to versionCode(archive),
        "signerSha256" to signerSha256(archive),
      )
    } catch (error: Throwable) {
      partial.delete()
      destination.delete()
      Log.e(TAG, "Secure update download/validation failed", error)
      throw error
    } finally {
      connection?.disconnect()
    }
  }

  private fun installVerifiedApk(path: String, promise: Promise) {
    val context = requireContext()
    if (!canRequestPackageInstalls(context)) {
      promise.reject("ERR_INSTALL_PERMISSION", "Allow RideX to install updates first", null)
      return
    }
    if (!installInProgress.compareAndSet(false, true)) {
      promise.reject("ERR_INSTALL_IN_PROGRESS", "An update installation is already running", null)
      return
    }

    var session: PackageInstaller.Session? = null
    try {
      val file = File(path)
      require(file.parentFile?.canonicalFile == updateDirectory(context).canonicalFile) {
        "APK is outside RideX private update storage"
      }
      validateArchive(context, file)

      val installer = context.packageManager.packageInstaller
      val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        .apply {
          setAppPackageName(context.packageName)
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED)
          }
        }
      val sessionId = installer.createSession(params)
      session = installer.openSession(sessionId)
      FileInputStream(file).use { input ->
        session.openWrite("ridex-update.apk", 0, file.length()).use { output ->
          input.copyTo(output, 64 * 1024)
          session.fsync(output)
        }
      }

      val receiver = object : BroadcastReceiver() {
        override fun onReceive(receiveContext: Context, intent: Intent) {
          when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
              val confirmation = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
              } else {
                @Suppress("DEPRECATION")
                intent.getParcelableExtra(Intent.EXTRA_INTENT)
              }
              if (confirmation == null) {
                finishInstallWithError(promise, "Android did not provide an install confirmation")
              } else {
                confirmation.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                receiveContext.startActivity(confirmation)
              }
            }
            PackageInstaller.STATUS_SUCCESS -> {
              unregisterInstallReceiver()
              installInProgress.set(false)
              promise.resolve(mapOf("status" to "installed"))
            }
            else -> {
              val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
                ?: "Android rejected the update"
              finishInstallWithError(promise, message)
            }
          }
        }
      }
      installReceiver = receiver
      val filter = IntentFilter(ACTION_INSTALL_RESULT)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
      } else {
        @Suppress("DEPRECATION")
        context.registerReceiver(receiver, filter)
      }

      val callback = Intent(ACTION_INSTALL_RESULT).setPackage(context.packageName)
      val pendingIntent = PendingIntent.getBroadcast(
        context,
        sessionId,
        callback,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
      )
      session.commit(pendingIntent.intentSender)
      session.close()
      session = null
    } catch (error: Throwable) {
      session?.abandon()
      unregisterInstallReceiver()
      installInProgress.set(false)
      Log.e(TAG, "Update installation failed", error)
      promise.reject("ERR_INSTALL_FAILED", error.message ?: "Update installation failed", error)
    }
  }

  private fun finishInstallWithError(promise: Promise, message: String) {
    unregisterInstallReceiver()
    installInProgress.set(false)
    Log.e(TAG, "Package installer failed: $message")
    promise.reject("ERR_INSTALL_FAILED", message, null)
  }

  private fun unregisterInstallReceiver() {
    val receiver = installReceiver ?: return
    installReceiver = null
    try {
      requireContext().unregisterReceiver(receiver)
    } catch (error: IllegalArgumentException) {
      Log.w(TAG, "Install receiver was already unregistered", error)
    }
  }

  private fun openValidatedConnection(sourceUrl: String): HttpURLConnection {
    var current = URL(sourceUrl)
    repeat(MAX_REDIRECTS + 1) { redirectCount ->
      validateDownloadUrl(current)
      val connection = (current.openConnection() as HttpURLConnection).apply {
        instanceFollowRedirects = false
        connectTimeout = CONNECT_TIMEOUT_MS
        readTimeout = READ_TIMEOUT_MS
        setRequestProperty("User-Agent", "RideX-Companion-Android-Updater")
        setRequestProperty("Accept", "application/octet-stream")
      }
      val status = connection.responseCode
      if (status in 300..399) {
        val location = connection.getHeaderField("Location")
          ?: throw IllegalStateException("GitHub redirect had no destination")
        connection.disconnect()
        require(redirectCount < MAX_REDIRECTS) { "Too many download redirects" }
        current = URL(current, location)
      } else {
        require(status == HttpURLConnection.HTTP_OK) { "APK download returned HTTP $status" }
        return connection
      }
    }
    throw IllegalStateException("Too many download redirects")
  }

  private fun validateDownloadUrl(url: URL) {
    require(url.protocol.equals("https", ignoreCase = true)) { "Update download must use HTTPS" }
    require(url.host.lowercase(Locale.US) in ALLOWED_DOWNLOAD_HOSTS) {
      "Update download host is not allowed"
    }
    require(url.userInfo == null) { "Update URL must not contain credentials" }
  }

  private fun validateArchive(context: Context, file: File): PackageInfo {
    require(file.isFile && file.length() in 1..MAX_APK_BYTES) { "Downloaded APK is missing or invalid" }
    val archive = archivePackageInfo(context.packageManager, file)
      ?: throw IllegalArgumentException("Downloaded file is not a readable Android APK")
    require(archive.packageName == context.packageName) { "APK package name does not match RideX" }

    val installed = installedPackageInfo(context)
    require(versionCode(archive) > versionCode(installed)) { "APK is not newer than the installed app" }
    require(signerSha256(archive) == signerSha256(installed)) {
      "APK signing certificate does not match the installed RideX app"
    }
    return archive
  }

  private fun installedPackageInfo(context: Context): PackageInfo =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      context.packageManager.getPackageInfo(
        context.packageName,
        PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong()),
      )
    } else {
      @Suppress("DEPRECATION")
      context.packageManager.getPackageInfo(context.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
    }

  private fun archivePackageInfo(packageManager: PackageManager, file: File): PackageInfo? {
    val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      packageManager.getPackageArchiveInfo(
        file.absolutePath,
        PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong()),
      )
    } else {
      @Suppress("DEPRECATION")
      packageManager.getPackageArchiveInfo(file.absolutePath, PackageManager.GET_SIGNING_CERTIFICATES)
    }
    info?.applicationInfo?.sourceDir = file.absolutePath
    info?.applicationInfo?.publicSourceDir = file.absolutePath
    return info
  }

  private fun signerSha256(info: PackageInfo): String {
    val signatures = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      val signingInfo = info.signingInfo ?: throw IllegalArgumentException("APK has no signing certificate")
      if (signingInfo.hasMultipleSigners()) signingInfo.apkContentsSigners
      else signingInfo.signingCertificateHistory
    } else {
      @Suppress("DEPRECATION")
      info.signatures
    }
    require(!signatures.isNullOrEmpty()) { "APK has no signing certificate" }
    return MessageDigest.getInstance("SHA-256").digest(signatures[0].toByteArray()).toHex()
  }

  private fun versionCode(info: PackageInfo): Long =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode
    else {
      @Suppress("DEPRECATION")
      info.versionCode.toLong()
    }

  private fun canRequestPackageInstalls(context: Context): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.O || context.packageManager.canRequestPackageInstalls()

  private fun updateDirectory(context: Context): File =
    File(context.cacheDir, "verified-updates").apply {
      if (!exists() && !mkdirs()) throw IllegalStateException("Could not create private update storage")
    }

  private fun ByteArray.toHex(): String = joinToString("") { byte -> "%02x".format(byte) }
}
