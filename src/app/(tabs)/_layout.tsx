import { Tabs } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import Icon from '@/components/Icon';
import { colors, fonts } from '@/theme';

const ICON_SIZE = 20;

export default function TabsLayout() {
  const insets = useSafeAreaInsets();

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.onSurfaceVariant,
        tabBarStyle: {
          backgroundColor: colors.surfaceContainer,
          borderTopColor: colors.outlineVariant,
          borderTopWidth: 0,
          elevation: 0,
          height: 64 + insets.bottom,
          paddingBottom: insets.bottom,
          paddingTop: 10,
        },
        tabBarLabelStyle: {
          fontFamily: fonts.body,
          fontSize: 11,
          letterSpacing: 0,

          marginTop: 4,
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Dash',
          tabBarIcon: ({ color }) => (
            <Icon color={color as string} name="solar:widget-linear" size={ICON_SIZE} />
          ),
        }}
      />
      <Tabs.Screen
        name="ride"
        options={{
          title: 'Navigate',
          tabBarIcon: ({ color }) => (
            <Icon color={color as string} name="solar:route-linear" size={ICON_SIZE} />
          ),
        }}
      />
      <Tabs.Screen
        name="stats"
        options={{
          title: 'Rides',
          tabBarIcon: ({ color }) => (
            <Icon color={color as string} name="solar:history-linear" size={ICON_SIZE} />
          ),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: 'Settings',
          tabBarIcon: ({ color }) => (
            <Icon color={color as string} name="solar:settings-linear" size={ICON_SIZE} />
          ),
        }}
      />
    </Tabs>
  );
}
