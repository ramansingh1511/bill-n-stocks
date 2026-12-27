import { post } from '../api.js';
import { ErrorBox, Field, useForm , BackButton } from '../ui.jsx';
import { checkPassword } from '../../../shared/validate.js';

export default function Login({ onDone, again = false, who = '' }) {
  const f = useForm({ username: '', password: '' });
  const submit = (e) => { e.preventDefault(); f.submit(async (v) => { await post('/auth/login', v); await onDone(); }); };
  if (again) {
    // Signed out while something was typed (the session ran out, or the password changed on another device):
    // sign in over the page, so the work stays.
    return (
      <form onSubmit={submit} noValidate>
        <h2 id="modal-title">Sign in again to keep your work</h2>
        <p id="modal-body" className="modal-body">You were signed out on this device. What {who ? `${who} typed` : 'you typed'} is still here and is not saved yet. {who ? `Sign in as ${who}, then save it.` : 'Sign in, then save it.'} If someone else signs in, it is deleted{who ? `, with any half-made bill of ${who}'s` : ''}.</p>
        <ErrorBox error={f.error} />
        <Field label="Username" id="re-username"><input id="re-username" autoComplete="username" autoCapitalize="none" value={f.values.username} onChange={f.set('username')} /></Field>
        <Field label="Password" id="re-password"><input id="re-password" type="password" autoComplete="current-password" value={f.values.password} onChange={f.set('password')} /></Field>
        <div className="modal-actions"><button className="btn primary" disabled={f.busy}>{f.busy ? 'Signing in…' : 'Sign in'}</button></div>
      </form>
    );
  }
  return (
    <div className="login">
      <section className="login-side">
        <div className="brand-side">Shop Billing</div>
        <h1>Billing and stock, on every counter device</h1>
        <p>GST bills to customers with or without a GSTIN, with one stock that stays right when two devices bill at once.</p>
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

export function ChangePassword({ user, forced, onDone, inBox = false }) {
  const f = useForm({ currentPassword: '', newPassword: '', repeat: '' }, { newPassword: (v) => checkPassword(v, { username: user.username, name: user.name }) });
  const submit = (e) => {
    e.preventDefault();
    if (f.values.newPassword !== f.values.repeat) { f.setError({ message: 'The two new passwords are not the same.' }); return; }
    f.submit(async ({ currentPassword, newPassword }) => { await post('/me/password', { currentPassword, newPassword }); onDone(forced ? undefined : 'Password changed.'); });
  };
  return (
    <div className={inBox ? '' : forced ? 'login-form center-page' : 'page narrow'}>
      {!forced && <BackButton fallback="" />}
      <form className={inBox ? '' : 'card'} onSubmit={submit} noValidate>
        <h2 id={inBox ? 'modal-title' : undefined}>{forced ? 'Choose your own password' : 'Change your password'}</h2>
        {forced && <p className="muted">{inBox ? 'You signed in with a temporary password. Pick one only you know; what you typed on the page is kept.' : 'Your account was set up with a temporary password. Pick one only you know.'}</p>}
        <ErrorBox error={f.error} />
        <Field label={forced ? 'Temporary password' : 'Current password'} id="cur" error={f.errors.currentPassword}>
          <input id="cur" type="password" autoComplete="current-password" value={f.values.currentPassword} onChange={f.set('currentPassword')} />
        </Field>
        <Field label="New password" id="new" error={f.errors.newPassword} hint="At least 8 characters. A few random words work well.">
          <input id="new" type="password" autoComplete="new-password" value={f.values.newPassword} onChange={f.set('newPassword')} onBlur={f.blur('newPassword')} />
        </Field>
        <Field label="New password again" id="rep"><input id="rep" type="password" autoComplete="new-password" value={f.values.repeat} onChange={f.set('repeat')} /></Field>
        <button className="btn primary" disabled={f.busy}>Save password</button>
        {!forced && <p className="hint">Your other devices will be signed out.</p>}
        {forced && <p className="hint">Not you? Close this page; nothing is changed until you save.</p>}
      </form>
    </div>
  );
}
