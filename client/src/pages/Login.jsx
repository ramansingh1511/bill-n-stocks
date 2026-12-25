import { post } from '../api.js';
import { ErrorBox, Field, useForm } from '../ui.jsx';
import { checkPassword } from '../../../shared/validate.js';

export default function Login({ onDone }) {
  const f = useForm({ username: '', password: '' });
  const submit = (e) => { e.preventDefault(); f.submit(async (v) => { await post('/auth/login', v); onDone(); }); };
  return (
    <div className="login">
      <section className="login-side">
        <div className="brand-side">Shop Billing</div>
        <h1>Billing and stock, on every counter device</h1>
        <p>GST and non-GST bills in separate books, with one stock that stays right when two devices bill at once.</p>
      </section>
      <section className="login-form">
        <form className="card" onSubmit={submit} noValidate>
          <h2>Sign in</h2>
          <ErrorBox error={f.error} />
          <Field label="Username" id="username"><input id="username" autoComplete="username" autoCapitalize="none" value={f.values.username} onChange={f.set('username')} /></Field>
          <Field label="Password" id="password"><input id="password" type="password" autoComplete="current-password" value={f.values.password} onChange={f.set('password')} /></Field>
          <button className="btn primary" disabled={f.busy}>{f.busy ? 'Signing in…' : 'Sign in'}</button>
          <p className="hint">Forgot your password? Ask your shop owner, or the administrator if you are the owner.</p>
        </form>
      </section>
    </div>
  );
}

export function ChangePassword({ user, forced, onDone }) {
  const f = useForm({ currentPassword: '', newPassword: '', repeat: '' });
  const local = f.values.newPassword ? checkPassword(f.values.newPassword, { username: user.username, name: user.name }) : null;
  const submit = (e) => {
    e.preventDefault();
    if (f.values.newPassword !== f.values.repeat) { f.setError({ message: 'The two new passwords are not the same.' }); return; }
    f.submit(async ({ currentPassword, newPassword }) => { await post('/me/password', { currentPassword, newPassword }); onDone(); });
  };
  return (
    <div className={forced ? 'login-form center-page' : 'page narrow'}>
      <form className="card" onSubmit={submit} noValidate>
        <h2>{forced ? 'Choose your own password' : 'Change password'}</h2>
        {forced && <p className="muted">Your account was set up with a temporary password. Pick one only you know.</p>}
        <ErrorBox error={f.error} />
        <Field label={forced ? 'Temporary password' : 'Current password'} id="cur" error={f.errors.currentPassword}>
          <input id="cur" type="password" autoComplete="current-password" value={f.values.currentPassword} onChange={f.set('currentPassword')} />
        </Field>
        <Field label="New password" id="new" error={f.errors.newPassword || local} hint="At least 8 characters. A few random words work well.">
          <input id="new" type="password" autoComplete="new-password" value={f.values.newPassword} onChange={f.set('newPassword')} />
        </Field>
        <Field label="New password again" id="rep"><input id="rep" type="password" autoComplete="new-password" value={f.values.repeat} onChange={f.set('repeat')} /></Field>
        <button className="btn primary" disabled={f.busy}>Save password</button>
        {!forced && <p className="hint">Your other devices will be signed out.</p>}
      </form>
    </div>
  );
}
