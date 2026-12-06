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

// この部分はクリスマスツリーの
// connect.jsにあるfirebaseConfigを
// そのままコピーしてください。

const firebaseConfig = {

  // 既存の設定をここにコピー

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