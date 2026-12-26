import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import { clearAccessToken, setAccessToken } from './services/googleAuth';

export const ALLOWED_EMAIL = 'sharamsha2002@gmail.com';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: { providerId?: string | null; email?: string | null }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const u = auth.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u?.uid,
      email: u?.email,
      emailVerified: u?.emailVerified,
      isAnonymous: u?.isAnonymous,
      tenantId: u?.tenantId,
      providerInfo: u?.providerData?.map((p) => ({ providerId: p.providerId, email: p.email })) || [],
    },
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function isAuthorizedEmail(email: string | null | undefined, emailVerified?: boolean): boolean {
  return Boolean(email && email.toLowerCase() === ALLOWED_EMAIL && emailVerified !== false);
}

export function getStandaloneUrl(): string {
  const url = new URL(window.location.href);
  if (url.hostname === '127.0.0.1') {
    url.hostname = 'localhost';
  }
  return url.toString();
}

export async function signInWithGoogle(
  includeDriveScope = false
): Promise<{
  needsExternalBrowser?: boolean;
  error?: string;
  driveConnected?: boolean;
}> {
  const standaloneUrl = new URL(window.location.href);
  if (standaloneUrl.hostname === '127.0.0.1') {
    standaloneUrl.hostname = 'localhost';
    window.location.replace(standaloneUrl.toString());
    return {};
  }

  try {
    const provider = new GoogleAuthProvider();
    if (includeDriveScope) {
      provider.addScope('https://www.googleapis.com/auth/drive');
    }
    provider.setCustomParameters({ prompt: 'select_account' });
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (includeDriveScope && credential?.accessToken) {
      setAccessToken(credential.accessToken);
      return { driveConnected: true };
    }
    return { driveConnected: false };
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code || '';
    if (
      code === 'auth/popup-blocked' ||
      code === 'auth/popup-closed-by-user' ||
      code === 'auth/cancelled-popup-request' ||
      code === 'auth/unauthorized-domain'
    ) {
      return {
        needsExternalBrowser: true,
        error:
          code === 'auth/unauthorized-domain'
            ? 'This domain is not yet authorized for sign-in. Open in a browser tab or wait a moment and reload.'
            : 'The sign-in popup was blocked or closed. Try again or open in a standalone browser tab.',
      };
    }
    return { error: err instanceof Error ? err.message : 'Sign-in failed.' };
  }
}

export async function signOutUser(): Promise<void> {
  clearAccessToken();
  await signOut(auth);
}
