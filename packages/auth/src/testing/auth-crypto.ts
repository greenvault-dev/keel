import type { AuthCrypto } from "../model.ts";
/** For tests only. Opaque handles with no cryptographic strength. */
export function fakeAuthCrypto(): AuthCrypto {
  const handles = new Map<string, string>();
  function hashToken(token: string) {
    const handle = handles.get(token) ?? "digest-" + String(handles.size);
    handles.set(token, handle);
    return handle;
  }
  return {
    hashToken,
    async hashPassword(password) {
      return hashToken("password:" + password.reveal());
    },
    async verifyPassword(password, phc) {
      return { ok: phc === hashToken("password:" + password.reveal()), needsRehash: false };
    },
  };
}
