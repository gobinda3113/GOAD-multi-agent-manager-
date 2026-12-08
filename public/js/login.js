import { api, $, $$, I, LOGO_INLINE, toast, modal } from './shared.js';

$('#login-rail').innerHTML = LOGO_INLINE;

for (const el of $$('.lead-icon')) el.innerHTML = I[el.dataset.icon] || '';
for (const btn of $$('[data-toggle-password]')) {
  btn.innerHTML = I.eye;
  btn.addEventListener('click', () => {
    const input = document.getElementById(btn.dataset.togglePassword);
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    btn.innerHTML = showing ? I.eye : I.eyeOff;
  });
}

const params = new URLSearchParams(location.search);
if (params.get('expired') === '1') {
  const box = $('#login-error');
  if (box) { box.hidden = false; box.textContent = 'Your session expired due to inactivity. Please sign in again.'; }
} else if (params.get('pw') === 'changed') {
  const box = $('#login-error');
  if (box) { box.className = 'form-success'; box.hidden = false; box.textContent = 'Password updated. Please sign in with your new password.'; }
}

// If already signed in, go straight through.
api('/api/me').then(({ user }) => {
  location.replace(user.role === 'admin' ? '/admin' : '/dashboard');
}).catch(() => {});

let otpChallenge = '';
let resetChallenge = '';

function showTab(which) {
  const login = which === 'login';
  const otp = which === 'otp';
  const forgot = which === 'forgot';
  const reset = which === 'reset';
  const onLoginTab = login || otp || forgot || reset;
  $('#tab-login').classList.toggle('active', onLoginTab);
  $('#tab-signup').classList.toggle('active', !onLoginTab);
  $('#tab-login').setAttribute('aria-selected', String(onLoginTab));
  $('#tab-signup').setAttribute('aria-selected', String(!onLoginTab));
  $('#login-form').hidden = !login;
  $('#signup-form').hidden = onLoginTab;
  $('#otp-form').hidden = !otp;
  $('#forgot-form').hidden = !forgot;
  $('#reset-form').hidden = !reset;
}
$('#tab-login').addEventListener('click', () => { otpChallenge = ''; resetChallenge = ''; showTab('login'); });
$('#tab-signup').addEventListener('click', () => { otpChallenge = ''; resetChallenge = ''; showTab('signup'); });
$('#go-signup').addEventListener('click', (e) => { e.preventDefault(); otpChallenge = ''; resetChallenge = ''; showTab('signup'); });
$('#go-login').addEventListener('click', (e) => { e.preventDefault(); otpChallenge = ''; resetChallenge = ''; showTab('login'); });
$('#otp-back').addEventListener('click', (e) => {
  e.preventDefault();
  otpChallenge = '';
  err('#otp-error', '');
  $('#otp-code').value = '';
  showTab('login');
});
$('#forgot-back').addEventListener('click', (e) => {
  e.preventDefault();
  err('#forgot-error', '');
  showTab('login');
});
$('#reset-back').addEventListener('click', (e) => {
  e.preventDefault();
  resetChallenge = '';
  err('#reset-error', '');
  showTab('login');
});

$('#forgot-link').addEventListener('click', (e) => {
  e.preventDefault();
  err('#forgot-error', '');
  $('#forgot-email').value = $('#login-email').value.trim();
  showTab('forgot');
  $('#forgot-email').focus();
});

function err(id, message) {
  const box = $(id);
  if (!message) { box.hidden = true; box.textContent = ''; return; }
  box.hidden = false;
  box.textContent = message;
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  err('#login-error', '');
  const email = $('#login-email').value.trim();
  const password = $('#login-password').value;
  if (!email || !password) return err('#login-error', 'Please enter your email and password.');
  const btn = $('#login-submit');
  btn.disabled = true;
  btn.textContent = 'Signing in…';
  try {
    const res = await api('/api/auth/login', { method: 'POST', body: { email, password, remember: $('#remember-me').checked } });
    if (res.otpRequired) {
      otpChallenge = res.challengeToken;
      $('#otp-hint').textContent = res.delivery === 'console'
        ? `No email provider is set yet — enter the 6-digit code logged in your server terminal for ${res.maskedEmail}.`
        : `Enter the 6-digit verification code sent to ${res.maskedEmail}.`;
      $('#otp-code').value = '';
      err('#otp-error', '');
      btn.disabled = false;
      btn.textContent = 'Login';
      showTab('otp');
      $('#otp-code').focus();
      return;
    }
    location.replace(res.redirect || '/dashboard');
  } catch (ex) {
    err('#login-error', ex.message);
    btn.disabled = false;
    btn.textContent = 'Login';
  }
});

$('#otp-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  err('#otp-error', '');
  const code = $('#otp-code').value.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(code)) return err('#otp-error', 'Please enter the 6-digit code.');
  const btn = $('#otp-submit');
  btn.disabled = true;
  btn.textContent = 'Verifying…';
  try {
    const res = await api('/api/auth/verify-otp', { method: 'POST', body: { challengeToken: otpChallenge, code } });
    location.replace(res.redirect || '/dashboard');
  } catch (ex) {
    err('#otp-error', ex.message);
    btn.disabled = false;
    btn.textContent = 'Verify & Login';
  }
});

$('#otp-resend').addEventListener('click', async (e) => {
  e.preventDefault();
  err('#otp-error', '');
  if (!otpChallenge) return showTab('login');
  try {
    const res = await api('/api/auth/resend-otp', { method: 'POST', body: { challengeToken: otpChallenge } });
    otpChallenge = res.challengeToken;
    $('#otp-hint').textContent = res.delivery === 'console'
      ? `New 6-digit code logged in your server terminal for ${res.maskedEmail}.`
      : `A new 6-digit code was sent to ${res.maskedEmail}.`;
    toast('Verification code resent', 'success');
  } catch (ex) {
    err('#otp-error', ex.message);
  }
});

$('#forgot-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  err('#forgot-error', '');
  const email = $('#forgot-email').value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return err('#forgot-error', 'Please enter a valid email address.');
  const btn = $('#forgot-submit');
  btn.disabled = true;
  btn.textContent = 'Sending code…';
  try {
    const res = await api('/api/auth/forgot-password', { method: 'POST', body: { email } });
    resetChallenge = res.challengeToken || '';
    $('#reset-hint').textContent = res.delivery === 'console'
      ? `No email provider is set yet — enter the 6-digit reset code logged in your server terminal for ${res.maskedEmail}.`
      : `If an account exists for ${res.maskedEmail}, a 6-digit reset code was sent.`;
    $('#reset-code').value = '';
    $('#reset-password').value = '';
    $('#reset-confirm').value = '';
    err('#reset-error', '');
    btn.disabled = false;
    btn.textContent = 'Send reset code';
    showTab('reset');
    $('#reset-code').focus();
  } catch (ex) {
    err('#forgot-error', ex.message);
    btn.disabled = false;
    btn.textContent = 'Send reset code';
  }
});

$('#reset-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  err('#reset-error', '');
  const code = $('#reset-code').value.replace(/\s+/g, '');
  const newPassword = $('#reset-password').value;
  const confirm = $('#reset-confirm').value;
  if (!/^\d{6}$/.test(code)) return err('#reset-error', 'Please enter the 6-digit code.');
  if (newPassword.length < 8) return err('#reset-error', 'Password must be at least 8 characters.');
  if (newPassword !== confirm) return err('#reset-error', 'Passwords do not match.');
  const btn = $('#reset-submit');
  btn.disabled = true;
  btn.textContent = 'Updating…';
  try {
    const res = await api('/api/auth/reset-password', {
      method: 'POST',
      body: { challengeToken: resetChallenge, code, newPassword, confirm },
    });
    resetChallenge = '';
    btn.disabled = false;
    btn.textContent = 'Reset Password';
    if (res.email) $('#login-email').value = res.email;
    $('#login-password').value = '';
    toast('Password updated — please log in.', 'success');
    showTab('login');
    $('#login-password').focus();
  } catch (ex) {
    err('#reset-error', ex.message);
    btn.disabled = false;
    btn.textContent = 'Reset Password';
  }
});

$('#reset-resend').addEventListener('click', async (e) => {
  e.preventDefault();
  err('#reset-error', '');
  if (!resetChallenge) return showTab('forgot');
  try {
    const res = await api('/api/auth/resend-otp', { method: 'POST', body: { challengeToken: resetChallenge } });
    resetChallenge = res.challengeToken;
    $('#reset-hint').textContent = res.delivery === 'console'
      ? `New 6-digit reset code logged in your server terminal for ${res.maskedEmail}.`
      : `A new 6-digit reset code was sent to ${res.maskedEmail}.`;
    toast('Reset code resent', 'success');
  } catch (ex) {
    err('#reset-error', ex.message);
  }
});

$('#signup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  err('#signup-error', '');
  const name = $('#signup-name').value.trim();
  const email = $('#signup-email').value.trim();
  const password = $('#signup-password').value;
  const confirm = $('#signup-confirm').value;
  if (name.length < 2) return err('#signup-error', 'Please enter your full name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return err('#signup-error', 'Please enter a valid email address.');
  if (password.length < 8) return err('#signup-error', 'Password must be at least 8 characters.');
  if (password !== confirm) return err('#signup-error', 'Passwords do not match.');
  const btn = $('#signup-submit');
  btn.disabled = true;
  btn.textContent = 'Creating account…';
  try {
    const res = await api('/api/auth/signup', { method: 'POST', body: { name, email, password, confirm } });
    toast('Account created — welcome to GOAD!', 'success');
    location.replace(res.redirect || '/dashboard');
  } catch (ex) {
    err('#signup-error', ex.message);
    btn.disabled = false;
    btn.textContent = 'Create account';
  }
});
