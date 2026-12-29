import { useState, type FormEvent } from "react";
import { Home, Lock, Mail } from "lucide-react";
import { getErrorMessage, isSupabaseConfigured, supabase } from "../lib/supabase";

export function AuthScreen() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setLoading(true);

    try {
      if (mode === "signin") {
        const { error: signInErr } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (signInErr) throw signInErr;
      } else {
        const { error: signUpErr } = await supabase.auth.signUp({
          email: email.trim(),
          password,
        });
        if (signUpErr) throw signUpErr;
        setNotice(
          "Akun terdaftar. Jika konfirmasi email aktif, cek kotak masuk Anda sebelum login."
        );
      }
    } catch (err) {
      setError(getErrorMessage(err, "Gagal melakukan autentikasi."));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="auth-wrap">
      <div className="auth-card">
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16 }}>
          <div
            style={{
              width: 46,
              height: 46,
              borderRadius: 16,
              background: "var(--night)",
              color: "var(--lime)",
              display: "grid",
              placeItems: "center",
            }}
          >
            <Home size={22} />
          </div>
          <div>
            <h1 style={{ margin: 0, fontSize: 20, fontWeight: 700 }}>RUMAHKU Finance</h1>
            <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
              Keuangan Keluarga Candra &amp; Bila
            </div>
          </div>
        </div>

        {!isSupabaseConfigured && (
          <div className="alert warn">
            <strong>Koneksi Supabase belum diisi.</strong>
            <br />
            Tambahkan <code>VITE_SUPABASE_URL</code> dan{" "}
            <code>VITE_SUPABASE_ANON_KEY</code> pada <code>.env.local</code> (lokal)
            atau Environment Variables di Vercel, lalu muat ulang halaman.
          </div>
        )}

        {error && <div className="alert error">{error}</div>}
        {notice && <div className="alert info">{notice}</div>}

        <div className="segmented two" style={{ marginBottom: 14 }}>
          <button
            type="button"
            className={mode === "signin" ? "active" : ""}
            onClick={() => setMode("signin")}
          >
            Masuk
          </button>
          <button
            type="button"
            className={mode === "signup" ? "active" : ""}
            onClick={() => setMode("signup")}
          >
            Daftar Akun
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="field">
            <label>
              <Mail size={12} style={{ verticalAlign: "middle", marginRight: 4 }} />
              Email (Candra / Bila)
            </label>
            <input
              className="input"
              type="email"
              required
              autoComplete="email"
              placeholder="nama@email.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div className="field">
            <label>
              <Lock size={12} style={{ verticalAlign: "middle", marginRight: 4 }} />
              Password
            </label>
            <input
              className="input"
              type="password"
              required
              minLength={6}
              autoComplete={mode === "signin" ? "current-password" : "new-password"}
              placeholder="Minimal 6 karakter"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          <div style={{ marginTop: 18 }}>
            <button
              className="btn-primary"
              type="submit"
              disabled={loading || !isSupabaseConfigured}
            >
              {loading
                ? "Memproses..."
                : mode === "signin"
                ? "Masuk ke RUMAHKU"
                : "Buat Akun"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
