/* KUPI Melody
   Firebase接続
   2026-12-06
*/

import {
  initializeApp
} from
  "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";

import {
  getAuth,
  signInAnonymously
} from
  "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";

import {
  getDatabase
} from
  "https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js";


// =====================================
// Firebase設定
// =====================================

const firebaseConfig = {
  apiKey: "AIzaSyDQsEeffSj1RjMpFjQpoppF8TPiV7DUWnw",
  authDomain: "kupi-christmas-tree.firebaseapp.com",
  databaseURL: "https://kupi-christmas-tree-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "kupi-christmas-tree",
  storageBucket: "kupi-christmas-tree.firebasestorage.app",
  messagingSenderId: "33974413489",
  appId: "1:33974413489:web:2b7922c87c18041b6dda90"
};


// =====================================
// Firebase初期化
// =====================================

const app = initializeApp(firebaseConfig);

export const auth = getAuth(app);

export const db = getDatabase(app);


// =====================================
// 匿名認証
// =====================================

async function login() {

  await auth.authStateReady();

  if (!auth.currentUser) {

    await signInAnonymously(auth);

  }

  return auth.currentUser;

}

export const ready = login();