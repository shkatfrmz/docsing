import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { api, getToken, setToken, SIGNED_OUT_EVENT } from "./api.js";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!getToken()) {
      setReady(true);
      return;
    }
    api.me()
      .then(setUser)
      .catch(() => {
        setToken("");
        setUser(null);
      })
      .finally(() => setReady(true));
  }, []);

  useEffect(() => {
    const onSignedOut = () => setUser(null);
    window.addEventListener(SIGNED_OUT_EVENT, onSignedOut);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, onSignedOut);
  }, []);

  const value = useMemo(() => ({
    user,
    ready,
    // Returns the new user, or { verify, signupId, email } when a code was
    // emailed to confirm the address first (then call confirmSignup).
    async signup(body) {
      const res = await api.signup(body);
      if (res.verify) return res;
      setToken(res.token);
      setUser(res.user);
      return res.user;
    },
    async confirmSignup(body) {
      const res = await api.signupConfirm(body);
      setToken(res.token);
      setUser(res.user);
      return res.user;
    },
    async login(body) {
      const res = await api.login(body);
      setToken(res.token);
      setUser(res.user);
      return res.user;
    },
    // Takes over a session created elsewhere, such as Microsoft sign-in.
    adopt(res) {
      setToken(res.token);
      setUser(res.user);
      return res.user;
    },
    async logout() {
      try { await api.logout(); } catch {}
      setToken("");
      setUser(null);
    },
    setUser,
  }), [user, ready]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}
