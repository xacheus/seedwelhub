import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  collection,
  doc,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  getDoc,
  getDocs,
  getCountFromServer,
  query,
  where,
  orderBy,
  limit as firestoreLimit,
  startAfter,
  serverTimestamp,
  onSnapshot,
  increment,
  arrayUnion,
  arrayRemove,
  deleteField,
  writeBatch,
  runTransaction,
  Timestamp,
} from 'firebase/firestore';
import { app } from './config';

// Single shared Firestore instance with a persistent on-device cache.
//
// The local cache means reads (once a document has been fetched) are served from
// IndexedDB instead of the network — so reopening the marketplace, product
// lists, profiles and conversations costs almost no data on repeat visits, and
// the whole app keeps working while the phone is offline or on a dead spot.
// Writes are still sent to the server as normal; the cache just answers reads.
//
// `initializeFirestore` throws if the instance was already created (e.g. during
// a Vite HMR reload), so we fall back to `getFirestore` in that case — it
// returns the same cached instance.
let firestoreDb;
try {
  firestoreDb = initializeFirestore(app, {
    localCache: persistentLocalCache({
      tabManager: persistentMultipleTabManager(),
    }),
  });
} catch (err) {
  // eslint-disable-next-line no-console
  console.warn('Firestore persistent cache unavailable, falling back to memory cache:', err?.message || err);
  firestoreDb = getFirestore(app);
}
export const db = firestoreDb;

export {
  collection,
  doc,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  getDoc,
  getDocs,
  getCountFromServer,
  query,
  where,
  orderBy,
  firestoreLimit as limit,
  startAfter,
  serverTimestamp,
  onSnapshot,
  increment,
  arrayUnion,
  arrayRemove,
  deleteField,
  writeBatch,
  runTransaction,
  Timestamp,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
};
