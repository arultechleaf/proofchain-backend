import React, { useEffect, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { Stack, useRouter, useSegments } from 'expo-router';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Loader } from '../src/components/ui';
import { listenForPush, registerPush } from '../src/services/push.service';
import { homeFor, useAuth } from '../src/store/auth.store';
import { useCart } from '../src/store/cart.store';
import { View } from 'react-native';
import { colors } from '../src/theme';

/** Which route group each role may open. */
const GROUP_OF: Record<string, string> = {
  customer: '(customer)',
  shop_owner: '(shop-owner)',
  shop_worker: '(labour)',
  admin: '(admin)',
};

/** The screen a notification link such as /orders/12 opens for a role. */
const screenFor = (role: string, link: string | null) => {
  const group = GROUP_OF[role];
  const order = link?.match(/^\/orders\/(\d+)$/);
  if (order) return `/${group}/order/${order[1]}`;
  return link === '/orders' ? `/${group}/orders` : `/${group}/notifications`;
};

export default function RootLayout() {
  const { user, ready, bootstrap } = useAuth();
  const resetCart = useCart((s) => s.reset);
  const segments = useSegments();
  const router = useRouter();
  const [opened, setOpened] = useState<{ link: string | null } | null>(null);

  useEffect(() => { void bootstrap(); }, [bootstrap]);

  // push: register this phone for whoever is signed in, and remember a tapped notification
  const pushUser = user && GROUP_OF[user.role] ? user.id : null;
  useEffect(() => { if (pushUser) void registerPush(); }, [pushUser]);
  useEffect(() => listenForPush((link) => setOpened({ link })), []);

  // open it once the user is signed in and inside their own part of the app
  useEffect(() => {
    if (!opened || !ready || !user || segments[0] !== GROUP_OF[user.role]) return;
    setOpened(null);
    router.push(screenFor(user.role, opened.link) as never);
  }, [opened, ready, user, segments, router]);

  // keep the user inside the part of the app that belongs to their role
  useEffect(() => {
    if (!ready) return;
    const group = segments[0] as string | undefined;
    if (!user) {
      resetCart();
      if (group !== '(auth)') router.replace('/(auth)/login');
      return;
    }
    const mine = GROUP_OF[user.role];
    if (!mine) {
      // an account with any other role cannot use the store app
      void useAuth.getState().logout();
      return;
    }
    if (group !== mine) router.replace(homeFor(user.role) as never);
  }, [user, ready, segments, router, resetCart]);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <StatusBar style="dark" />
        {!ready ? (
          <View style={{ flex: 1, backgroundColor: colors.background, justifyContent: 'center' }}>
            <Loader label="Starting Namma Store…" />
          </View>
        ) : (
          <Stack screenOptions={{ headerShown: false, animation: 'fade' }} />
        )}
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
