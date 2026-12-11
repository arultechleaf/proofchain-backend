import { Platform } from 'react-native';
import { isRunningInExpoGo } from 'expo';
import { api } from './api';

type Notifications = typeof import('expo-notifications');

const CHANNEL = 'default';
let currentToken: string | null = null;

/**
 * Push works in an Android build of this app. It is skipped in Expo Go (not supported there), on the web,
 * and on iOS, where expo-notifications returns an Apple token that Firebase cannot send to directly.
 * The module is loaded on demand because loading it in Expo Go only produces warnings.
 */
const load = (): Notifications | null =>
  Platform.OS === 'android' && !isRunningInExpoGo() ? (require('expo-notifications') as Notifications) : null;

/** Ask for permission and tell the server to send this user's notifications to this phone. */
export async function registerPush(): Promise<void> {
  const N = load();
  if (!N) return;
  try {
    // Android 13+ only shows the permission question once a channel exists
    await N.setNotificationChannelAsync(CHANNEL, { name: 'Order updates', importance: N.AndroidImportance.HIGH });
    let { granted, canAskAgain } = await N.getPermissionsAsync();
    if (!granted && canAskAgain) ({ granted } = await N.requestPermissionsAsync());
    if (!granted) return;
    const token = String((await N.getDevicePushTokenAsync()).data);
    await api.post('/notifications/devices', { token, platform: 'android' });
    currentToken = token;
  } catch (err) {
    // the in-app notification list works without push
    if (__DEV__) console.warn('Push notifications are not available:', (err as Error).message);
  }
}

/** Stop sending this user's notifications to this phone. Call it while still signed in. */
export async function unregisterPush(): Promise<void> {
  if (!currentToken) return;
  const token = currentToken;
  currentToken = null;
  try {
    await api.post('/notifications/devices/unregister', { token }, { timeout: 5000 });
  } catch {
    /* the token moves to the next user who signs in on this phone */
  }
}

/** Show notifications while the app is open, and report the link of the ones the user taps. */
export function listenForPush(onOpen: (link: string | null) => void): () => void {
  const N = load();
  if (!N) return () => undefined;

  N.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false,
    }),
  });

  let handled: string | null = null;
  const open = (response: import('expo-notifications').NotificationResponse | null) => {
    if (!response || response.notification.request.identifier === handled) return;
    handled = response.notification.request.identifier;
    N.clearLastNotificationResponse();
    const link = response.notification.request.content.data?.link;
    onOpen(typeof link === 'string' ? link : null);
  };

  open(N.getLastNotificationResponse()); // the tap that started the app
  const tapped = N.addNotificationResponseReceivedListener(open);
  return () => tapped.remove();
}
