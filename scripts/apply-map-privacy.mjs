// MapLibre RN 11.3.4 emits credentials to debug logs before JS filtering.
// Disable transform tracing at its source. Fail closed if upstream changes.
import { readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { join, relative, isAbsolute } from 'node:path';

const root = realpathSync(new URL('../', import.meta.url));
const lib = realpathSync(join(root, 'node_modules/@maplibre/maplibre-react-native'));
if (relative(root, lib).startsWith('..') || isAbsolute(relative(root, lib))) {
  throw Error('Install MapLibre inside the project before applying privacy changes');
}
const android = 'android/src/main/java/org/maplibre/reactnative/';
function patch(file, pattern, replacement) {
  const path = join(lib, file);
  const source = readFileSync(path, 'utf8');
  if (source.includes(replacement)) return;
  if (!pattern.test(source)) throw Error('Review MapLibre compatibility in ' + file);
  writeFileSync(path, source.replace(pattern, replacement));
}
patch(android + 'modules/TransformRequestInterceptor.kt',
  /    private fun debugLog\(message: String\) \{[^]*?    private fun errorLog\(message: String\) \{[^]*?\n    \}/,
  `    private fun debugLog(message: String) = Unit
    private fun errorLog(message: String) = Unit`);
// The UI thread can replace credentials while HTTP workers iterate the map.
patch(android + 'modules/TransformRequestInterceptor.kt',
  /private val urlSearchParams: LinkedHashMap<String, UrlSearchParamConfig> = LinkedHashMap\(\)/,
  'private val urlSearchParams = java.util.concurrent.ConcurrentHashMap<String, UrlSearchParamConfig>()');
patch('ios/modules/transform-request/MLRNTransformRequest.m',
  /- \(void\)debugLog:[^]*?- \(void\)errorLog:[^]*?\n\}/,
  `- (void)debugLog:(NSString *)message {}
- (void)errorLog:(NSString *)message {}`);

// The JS layer API requires a fixed beforeId. Provider layer IDs vary by
// theme and language. Insert route lines below the trailing label stack.
patch(android + 'components/layer/MLRNLayer.kt',
  /(?:        if \(layer is LineLayer && \(mID\?\.startsWith\("route"\)[^]*?\n        \}\r?\n\r?\n)?        if \(userLocationBackgroundLayer != null\) \{/,
  `        if (layer is LineLayer && (mID?.startsWith("route") == true || mID?.startsWith("altLine") == true)) {
            val layers = style.getLayers().takeWhile { it.getId() != userBackgroundID }
            val topRoad = layers.indexOfLast { it is LineLayer }
            val label = layers.drop(topRoad + 1).firstOrNull { it is SymbolLayer }
            if (label != null) {
                style.addLayerBelow(layer, label.getId())
                mMapView!!.layerAdded(layer)
                return
            }
        }

        if (userLocationBackgroundLayer != null) {`);
