import { MaterialCommunityIcons } from '@expo/vector-icons';
import * as Location from 'expo-location';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import Icon from '@/components/Icon';
import PrimaryButton from '@/components/PrimaryButton';
import SectionLabel from '@/components/SectionLabel';
import { log } from '@/lib/log';
import type { Candidate, Point } from '@/services/place-ranking';
import { freshOrigin, nearbyCategories, resolvePlace, searchPlaces, type Fix } from '@/services/geocoding';
import {
  getSearchHistory,
  getSavedPlaces,
  pushSearchHistory,
  type HistoryEntry,
  type SavedPlace,
} from '@/services/storage';
import { useNavigation } from '@/state/navigation';
import { useNavSource } from '@/state/nav-source';
import { usePlanner } from '@/state/planner';
import { colors, fonts, radius, spacing } from '@/theme';

const TAG = 'Search';

/**
 * `search` is a card modal (src/app/_layout.tsx), so the view frame already
 * sits in window coordinates and the keyboard overlap needs no extra offset.
 * Kept as an explicit knob in case the presentation ever changes to a sheet.
 */
const KEYBOARD_VERTICAL_OFFSET = 0;

// ─── Shared row layout ────────────────────────────────────────────────────────

function Row({
  leading,
  title,
  subtitle,
  trailing,
  onPress,
  accent = false,
  isLast = false,
}: {
  leading: ReactNode;
  title: string;
  subtitle?: string;
  trailing?: ReactNode;
  onPress: () => void;
  accent?: boolean;
  isLast?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        !isLast && styles.rowDivider,
        accent && styles.rowAccent,
        pressed && styles.rowPressed,
      ]}
    >
      {leading}
      <View style={styles.rowText}>
        <Text numberOfLines={1} style={styles.rowTitle}>
          {title}
        </Text>
        {subtitle ? (
          <Text numberOfLines={1} style={styles.rowSubtitle}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {trailing ?? null}
    </Pressable>
  );
}

// ─── Section wrapper (mono index label + bordered card) ───────────────────────

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <SectionLabel>{label}</SectionLabel>
      <View style={styles.card}>{children}</View>
    </View>
  );
}

function savedPlaceIcon(place: SavedPlace): string {
  if (place.label === 'Home') return 'ph:house';
  if (place.label === 'Work') return 'ph:briefcase';
  return 'ph:map-pin';
}

// ─── Main screen ──────────────────────────────────────────────────────────────

export default function SearchScreen() {
  const [query, setQuery] = useState('');
  const [searchError, setSearchError] = useState('');
  const [biased, setBiased] = useState(false);
  const [source, setSource] = useState<'autocomplete' | 'textsearch' | 'photon' | 'nearbysearch'>('autocomplete');
  const fix = useRef<Fix | undefined>(undefined);
  const lastQuery = useRef('');
  const [openError, setOpenError] = useState(false);
  const requestRef = useRef<AbortController | null>(null);
  const selecting = useRef(false);
  const [results, setResults] = useState<Candidate[]>([]);
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [savedPlaces, setSavedPlaces] = useState<SavedPlace[]>([]);
  const [inputFocused, setInputFocused] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchSeqRef = useRef(0);
  const inputRef = useRef<TextInput>(null);

  const setDestination = useNavigation((s) => s.setDestination);

  // Check nav mode — if Google Maps bridge, open Google Maps instead of in-app routing
  const navMode = useNavSource((s) => s.mode);
  const picking = useLocalSearchParams<{ pickStop?: string }>().pickStop === '1' && navMode === 'ola';

  // Load history + saved places on mount
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [hist, saved] = await Promise.all([getSearchHistory(3), getSavedPlaces()]);
        if (cancelled) return;
        setHistory(hist);
        setSavedPlaces(saved);
      } catch {
        log.error(TAG, 'Failed to load search history / saved places');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Focus after the entrance has settled; avoid competing autoFocus requests.
  // autoFocus alone is unreliable on Android modals — the OS drops the focus
  // request if the screen hasn't finished animating when the component mounts.
  useEffect(() => {
    const timer = setTimeout(() => {
      inputRef.current?.focus();
    }, 350);
    return () => clearTimeout(timer);
  }, []);

  const cancel = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    searchSeqRef.current++;
    requestRef.current?.abort();
    selecting.current = false;
  }, []);

  useFocusEffect(useCallback(() => {
    let active = true;
    const accept = (position: Location.LocationObject | null) => {
      if (!active || !position) return false;
      const { latitude: lat, longitude: lon, accuracy } = position.coords;
      const sample = { lat, lon, accuracy, timestamp: position.timestamp };
      if (!freshOrigin(sample)) return false;
      fix.current = sample;
      return true;
    };
    const deadline = setTimeout(() => { active = false; }, 5000);
    void (async () => {
      if (!(await Location.getForegroundPermissionsAsync()).granted || !active) return;
      const recent = await Location.getLastKnownPositionAsync({ maxAge: 300000, requiredAccuracy: 1000 });
      if (!accept(recent) && active) {
        accept(await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Low, mayShowUserSettingsDialog: false,
        }));
      }
    })().catch(() => { /* Search remains available without a fix. */ });
    return () => {
      active = false;
      clearTimeout(deadline);
      fix.current = undefined;
      cancel();
    };
  }, [cancel]));

  const runSearch = (
    text: string, endpoint: typeof source = 'autocomplete', immediate = false,
  ) => {
    setQuery(text);
    const q = text.trim();
    if (!immediate && lastQuery.current === q) return;
    lastQuery.current = q;
    cancel();
    const seq = searchSeqRef.current;
    setSearchError('');
    setOpenError(false);
    if (endpoint !== 'textsearch') {
      setResults([]);
      setSource(endpoint);
    }
    setLoading(q.length >= 2);
    if (q.length < 2) return;

    debounceRef.current = setTimeout(async () => {
      const request = new AbortController();
      requestRef.current = request;
      try {
        const permitted = endpoint !== 'photon' &&
          await Location.getForegroundPermissionsAsync().then(p => p.granted, () => false);
        if (seq !== searchSeqRef.current) return;
        if (!permitted && endpoint !== 'photon') fix.current = undefined;
        if (permitted && endpoint === 'nearbysearch' && !freshOrigin(fix.current)) {
          const last = await Location.getLastKnownPositionAsync({ maxAge: 300000, requiredAccuracy: 1000 }).catch(() => null);
          if (seq !== searchSeqRef.current) return;
          if (last) fix.current = { lat: last.coords.latitude, lon: last.coords.longitude,
            accuracy: last.coords.accuracy, timestamp: last.timestamp };
        }
        const sample = permitted ? fix.current : undefined;
        const places = await searchPlaces(q, request.signal, endpoint, sample, results);
        if (seq !== searchSeqRef.current) return;
        setBiased(!!freshOrigin(sample));
        setSource(endpoint);
        setResults(places);
      } catch (error) {
        if (seq === searchSeqRef.current) setSearchError((error as Error).message);
      } finally {
        if (seq === searchSeqRef.current) setLoading(false);
      }
    }, immediate ? 0 : 400);
  };
  const handleChange = (text: string) => runSearch(text);

  const handleSelect = useCallback(
    async (item: Pick<Candidate, 'name' | 'displayName' | 'point' | 'providerId'>) => {
      if (selecting.current || item.name === '__PIN_DROP__') return;
      cancel();
      selecting.current = true;
      const request = new AbortController();
      requestRef.current = request;
      setOpenError(false);
      setSearchError('');
      setLoading(true);
      Keyboard.dismiss();
      let point: Point;
      try {
        point = await resolvePlace(item, request.signal);
      } catch (error) {
        if (request.signal.aborted) return;
        selecting.current = false;
        setLoading(false);
        setSearchError((error as Error).message);
        return;
      }
      if (request.signal.aborted) return;
      setLoading(false);
      const place = { name: item.name, displayName: item.displayName, ...point };
      if (picking) {
        const error = usePlanner.getState().add(place);
        if (error) {
          selecting.current = false;
          setSearchError(error);
          return;
        }
        if (router.canGoBack()) router.back();
        else router.replace('/planner');
        return;
      }
      // Only refresh existing local entries. Keep provider results transient.
      if (!('id' in item)) {
        pushSearchHistory(place).catch(() => log.error(TAG, 'History update failed'));
      }

      if (navMode === 'google-maps') {
        // Open Google Maps in navigation mode directly to this coordinate
        // google.navigation:q=LAT,LON is an Android intent that launches turn-by-turn immediately
        const navUrl = `google.navigation:q=${place.lat},${place.lon}`;
        const fallbackUrl =
          `https://www.google.com/maps/dir/?api=1` +
          `&destination=${place.lat},${place.lon}`;

        try {
          const canOpen = Platform.OS === 'android' && (await Linking.canOpenURL(navUrl));
          if (request.signal.aborted) return;
          await Linking.openURL(canOpen ? navUrl : fallbackUrl);
        } catch {
          if (request.signal.aborted) return;
          // Last resort: universal web link
          log.error(TAG, 'Google Maps intent failed, trying web fallback');
          try { await Linking.openURL(fallbackUrl); }
          catch {
            if (request.signal.aborted) return;
            log.error(TAG, 'Google Maps web fallback failed');
            selecting.current = false;
            setOpenError(true);
            return;
          }
        }
        if (request.signal.aborted) return;
        selecting.current = false;
        router.dismissTo('/(tabs)/ride');
        return;
      }

      // OLA / Just Record mode — normal in-app destination
      setDestination({ name: place.name, lat: place.lat, lon: place.lon });
      router.dismissTo('/(tabs)/ride');
    },
    [setDestination, navMode, cancel, picking],
  );

  const handleClose = useCallback(() => {
    cancel();
    Keyboard.dismiss();
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)');
  }, [cancel]);

  const handleDropPin = useCallback(() => {
    cancel();
    Keyboard.dismiss();
    setDestination({ name: '__PIN_DROP__', lat: 0, lon: 0 });
    router.dismissTo('/(tabs)/ride');
  }, [setDestination, cancel]);

  const isSearching = query.trim().length >= 2;

  const photon = source === 'photon';
  const weak = results[0]?.weak;
  const more = () => runSearch(query, 'textsearch', true);

  return (
    <KeyboardAvoidingView
      keyboardVerticalOffset={KEYBOARD_VERTICAL_OFFSET}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={styles.screen}
    >
      <SafeAreaView edges={['top', 'bottom']} style={styles.safe}>
        {/* ── Header + search input ── */}
        <View style={styles.headerBlock}>
          <View style={styles.header}>
            <View style={styles.headerText}>
              <SectionLabel>{'01 / DESTINATION'}</SectionLabel>
              <Text style={styles.screenTitle}>{picking ? 'Add a stop' : 'Where to?'}</Text>
            </View>
            <Pressable
              accessibilityLabel="Close"
              accessibilityRole="button"
              hitSlop={12}
              onPress={handleClose}
              style={({ pressed }) => [styles.closeBtn, pressed && styles.closeBtnPressed]}
            >
              <Icon color={colors.onSurface} name="ph:x" size={20} />
            </Pressable>
          </View>

          <View style={[styles.inputWrap, inputFocused && styles.inputWrapFocused]}>
            <Icon color={colors.accentFg} name="ph:magnifying-glass" size={20} />
            <TextInput
              ref={inputRef}
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={handleChange}
              onFocus={() => setInputFocused(true)}
              onBlur={() => setInputFocused(false)}
              placeholder="Search a destination"
              placeholderTextColor={colors.onSurfaceMuted}
              returnKeyType="search"
              onSubmitEditing={() => {
                if (isSearching && !loading && !searchError && source === 'autocomplete') more();
              }}
              selectionColor={colors.primary}
              style={styles.input}
              value={query}
            />
            {loading ? (
              <ActivityIndicator color={colors.primary} size="small" />
            ) : null}
            {query.length > 0 ? (
              <Pressable
                accessibilityLabel="Clear search"
                accessibilityRole="button"
                style={styles.clearSearch}
                onPress={() => handleChange('')}
              >
                <Icon color={colors.onSurfaceVariant} name="ph:x-circle" size={20} />
              </Pressable>
            ) : null}
          </View>

          {/* Google Maps bridge mode banner */}
          {navMode === 'google-maps' ? (
            <View style={styles.gmapsBanner}>
              <MaterialCommunityIcons color="#4285F4" name="google-maps" size={14} />
              <Text style={styles.gmapsBannerText}>
                Google Maps mode — selecting a result opens navigation directly
              </Text>
            </View>
          ) : null}
        </View>

        <ScrollView
          style={styles.resultsScroll}
          contentContainerStyle={styles.scrollContent}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <Text style={styles.emptyHint}>
            Ola may use your permitted location for nearby results. Add a city to search farther away.
          </Text>
          {!isSearching && (
            <View style={styles.categories}>
              {nearbyCategories.map(category => (
                <Pressable key={category} accessibilityRole="button" accessibilityLabel={'Nearby ' + category}
                  style={styles.category} onPress={() => { Keyboard.dismiss(); runSearch(category, 'nearbysearch', true); }}>
                  <Text style={styles.categoryLabel}>{category}</Text>
                </Pressable>
              ))}
            </View>
          )}
          {source === 'nearbysearch' && isSearching && (
            <Text style={styles.emptyHint}>Ola Nearby · within 5 km · straight-line distances</Text>
          )}
          {/* ── Search results ── */}
          {isSearching && !loading && results.length > 0 ? (
            <Section label={photon ? 'PHOTON · © OPENSTREETMAP' : biased ? 'OLA MAPS · WITH DISTANCE' : 'OLA MAPS'}>
              {weak ? <Text style={styles.emptyHint}>No close match confirmed. Check the name and area.</Text> : null}
              {results.map((place, index) => (
                <Row
                  key={place.id}
                  accent={index === 0 && !weak}
                  isLast={index === results.length - 1}
                  leading={
                    index === 0 && !weak ? (
                      <Icon color={colors.primary} name="ph:map-pin-fill" size={20} />
                    ) : (
                      <Icon color={colors.onSurfaceVariant} name="ph:map-pin" size={20} />
                    )
                  }
                  onPress={() => handleSelect(place)}
                  subtitle={[
                    place.distanceKm == null ? null : place.distanceKm.toFixed(1) + ' km',
                    !place.point ? 'Check pin on tap' : null,
                    place.locality !== place.name ? place.locality : null,
                  ].filter(Boolean).join(' · ')}
                  title={place.name}
                />
              ))}
            </Section>
          ) : null}

          {openError ? <Text accessibilityRole="alert" style={styles.errorText}>Couldn’t open Google Maps. Try selecting the place again.</Text> : null}
          {!loading && searchError ? (
            <View style={styles.emptyState}>
              <Text accessibilityRole="alert" style={styles.emptyHint}>{searchError}</Text>
              {isSearching ? <PrimaryButton label="Retry Ola search" onPress={() => runSearch(query, source === 'nearbysearch' ? source : 'autocomplete', true)} variant="outline" /> : null}
            </View>
          ) : null}
          {/* No results */}
          {isSearching && !loading && !searchError && results.length === 0 ? (
            <View style={styles.emptyState}>
              <MaterialCommunityIcons
                color={colors.outlineVariant}
                name="map-search-outline"
                size={48}
              />
              <Text style={styles.emptyTitle}>No places found</Text>
              <Text style={styles.emptyHint}>Try including a locality, city or PIN code.</Text>
            </View>
          ) : null}

          {isSearching && !loading && source === 'autocomplete' && !searchError ? (
            <PrimaryButton label="More results · Ola Text Search" onPress={more} variant="outline" />
          ) : null}
          {isSearching && !loading && !photon && (searchError || !results.length || weak) ? (
            <View style={styles.section}>
              <Text style={styles.emptyHint}>Send only your search text to Photon (OpenStreetMap), without GPS.</Text>
              <PrimaryButton label="Search with Photon" onPress={() => runSearch(query, 'photon', true)} variant="outline" />
            </View>
          ) : null}
          {!isSearching && navMode === 'ola' && !picking ? (
            <PrimaryButton label="Plan stops or compare travel times" variant="outline"
              onPress={() => { cancel(); Keyboard.dismiss(); router.replace('/planner'); }} />
          ) : null}
          {/* ── Recent history ── */}
          {!isSearching && history.length > 0 ? (
            <Section label="RECENT">
              {history.map((h, index) => (
                <Row
                  key={h.id}
                  isLast={index === history.length - 1}
                  leading={<Icon color={colors.onSurfaceVariant} name="ph:clock" size={20} />}
                  onPress={() =>
                    handleSelect({
                      name: h.name,
                      displayName: h.displayName,
                      point: { lat: h.lat, lon: h.lon },
                    })
                  }
                  title={h.name}
                  trailing={<Icon color={colors.onSurfaceVariant} name="ph:arrow-up-left" size={16} />}
                />
              ))}
            </Section>
          ) : null}

          {/* ── Saved places (Home / Work) ── */}
          {!isSearching && savedPlaces.length > 0 ? (
            <Section label="SAVED PLACES">
              {savedPlaces.map((sp, index) => {
                const unset = sp.lat === 0 && sp.lon === 0;
                return (
                  <Row
                    key={sp.id}
                    isLast={index === savedPlaces.length - 1}
                    leading={
                      <View style={styles.savedIconBox}>
                        <Icon color={colors.accentFg} name={savedPlaceIcon(sp)} size={16} />
                      </View>
                    }
                    onPress={() => {
                      if (unset) {
                        // Not set yet — focus the search input
                        inputRef.current?.focus();
                        return;
                      }
                      handleSelect({
                        name: sp.label,
                        displayName: sp.name,
                        point: { lat: sp.lat, lon: sp.lon },
                      });
                    }}
                    subtitle={unset ? 'Not set' : sp.name || 'Not set'}
                    title={sp.label}
                  />
                );
              })}
            </Section>
          ) : null}

          {/* ── Drop pin ── */}
          {navMode === 'ola' && !picking ? <View style={styles.dropPinCard}>
            <Row
              isLast
              leading={<Icon color={colors.onSurface} name="ph:crosshair" size={20} />}
              onPress={handleDropPin}
              title="Drop a pin on map"
              trailing={<Icon color={colors.onSurfaceVariant} name="ph:caret-right" size={16} />}
            />
          </View> : null}

          {/* Empty-history hint */}
          {!isSearching && history.length === 0 && savedPlaces.every((sp) => sp.lat === 0) ? (
            <View style={styles.emptyState}>
              <MaterialCommunityIcons
                color={colors.outlineVariant}
                name="map-marker-radius-outline"
                size={48}
              />
              <Text style={styles.emptyTitle}>Where are you headed?</Text>
              <Text style={styles.emptyHint}>Type a place name above to search</Text>
            </View>
          ) : null}
        </ScrollView>
      </SafeAreaView>
    </KeyboardAvoidingView>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  errorText: { fontFamily: fonts.body, fontSize: 14, lineHeight: 22, color: colors.error },
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },
  safe: {
    flex: 1,
  },

  // Header block
  resultsScroll: {
    flex: 1,
    minHeight: 0,
  },
  headerBlock: {
    flexShrink: 0,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingBottom: spacing.md,
  },
  headerText: {
    flex: 1,
    gap: spacing.xs,
  },
  screenTitle: {
    fontFamily: fonts.displayBold,
    fontSize: 32,
    lineHeight: 40,
    letterSpacing: -0.3,
    color: colors.onSurface,
  },
  closeBtn: {
    width: 48,
    height: 48,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceContainerHigh,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeBtnPressed: {
    opacity: 0.7,
  },

  // Search input
  inputWrap: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.outlineVariant,
    backgroundColor: colors.surfaceInput,
  },
  inputWrapFocused: {
    borderColor: colors.primary,
  },
  clearSearch: {
    width: 48, height: 48, alignItems: 'center', justifyContent: 'center',
  },
  input: {
    flex: 1,
    fontFamily: fonts.body,
    fontSize: 15,
    color: colors.onSurface,
    paddingVertical: 12,
    paddingHorizontal: 0,
    minHeight: 54,
    textAlignVertical: 'center',
    includeFontPadding: false,
  },

  // Google Maps mode banner
  gmapsBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.sm,
    backgroundColor: 'rgba(66,133,244,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(66,133,244,0.2)',
    borderRadius: radius.md,
  },
  gmapsBannerText: {
    flex: 1,
    fontFamily: fonts.body,
    fontSize: 12,
    lineHeight: 16,
    color: '#4285F4',
  },

  // Sections
  scrollContent: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.lg,
    paddingBottom: spacing.xxl,
    gap: spacing.lg,
  },
  categories: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  category: { backgroundColor: colors.surfaceContainer, paddingHorizontal: 14, minHeight: 44,
    borderRadius: 22, justifyContent: 'center' },
  categoryLabel: { fontFamily: fonts.body, color: colors.onSurface, fontSize: 14 },
  section: {
    gap: spacing.sm,
  },
  card: {
    backgroundColor: colors.background,
    borderWidth: 0,
    borderColor: colors.outlineVariant,
    borderRadius: radius.md,
    overflow: 'hidden',
  },

  // Rows
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 76,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderLeftWidth: 0,
    borderLeftColor: 'transparent',
  },
  rowDivider: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.outlineVariant,
  },
  rowAccent: {
    backgroundColor: colors.accentSurface,
  },
  rowPressed: {
    backgroundColor: colors.surfaceContainerHigh,
  },
  rowText: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  rowTitle: {
    fontFamily: fonts.bodyBold,
    fontSize: 15,
    lineHeight: 22,
    color: colors.onSurface,
  },
  rowSubtitle: {
    fontFamily: fonts.body,
    fontSize: 12,
    lineHeight: 16,
    color: colors.onSurfaceVariant,
  },

  // Saved place icon box
  savedIconBox: {
    width: 32,
    height: 32,
    borderRadius: radius.md,
    backgroundColor: colors.accentSurface,
    alignItems: 'center',
    justifyContent: 'center',
  },

  // Drop pin row
  dropPinCard: {
    backgroundColor: colors.surfaceContainerHigh,
    borderWidth: 1,
    borderColor: colors.outlineVariant,
    borderRadius: radius.md,
    overflow: 'hidden',
  },

  // Empty states
  emptyState: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.lg,
  },
  emptyTitle: {
    fontFamily: fonts.bodyBold,
    fontSize: 16,
    color: colors.onSurfaceVariant,
  },
  emptyHint: {
    fontFamily: fonts.body,
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
    color: colors.onSurfaceMuted,
  },
});
