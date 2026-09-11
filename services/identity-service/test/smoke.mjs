import { randomUUID } from 'node:crypto';

const baseUrl = process.env.IDENTITY_BASE_URL ?? 'http://localhost:3001/api';
const email = `identity-smoke-${randomUUID()}@example.com`;

async function request(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...options.headers,
    },
  });
  const text = await response.text();
  const body = text ? JSON.parse(text) : undefined;
  if (!response.ok) {
    const error = new Error(`${options.method ?? 'GET'} ${path} returned ${response.status}`);
    error.response = body;
    throw error;
  }
  return body;
}

async function expectedError(path, body) {
  try {
    await request(path, { method: 'POST', body: JSON.stringify(body) });
    return 'UNEXPECTED_SUCCESS';
  } catch (error) {
    return error.response?.code ?? 'UNEXPECTED_ERROR';
  }
}

const registered = await request('/auth/register', {
  method: 'POST',
  body: JSON.stringify({ fullName: 'Smoke Test', email, password: 'InitialPass123!' }),
});
const login = await request('/auth/login', {
  method: 'POST',
  body: JSON.stringify({ email, password: 'InitialPass123!' }),
});
const authorization = { authorization: `Bearer ${login.accessToken}` };
const profile = await request('/users/profile', { headers: authorization });
const updated = await request('/users/profile', {
  method: 'PATCH',
  headers: authorization,
  body: JSON.stringify({ firstName: 'Updated', lastName: 'User' }),
});
const rotated = await request('/auth/refresh', {
  method: 'POST',
  body: JSON.stringify({ refreshToken: login.refreshToken }),
});
const reusedTokenCode = await expectedError('/auth/refresh', {
  refreshToken: login.refreshToken,
});
const tokenFamilyRevokedCode = await expectedError('/auth/refresh', {
  refreshToken: rotated.refreshToken,
});

const secondLogin = await request('/auth/login', {
  method: 'POST',
  body: JSON.stringify({ email, password: 'InitialPass123!' }),
});
await request('/auth/logout', {
  method: 'POST',
  headers: { authorization: `Bearer ${secondLogin.accessToken}` },
  body: JSON.stringify({ refreshToken: secondLogin.refreshToken }),
});

const forgot = await request('/auth/forgot-password', {
  method: 'POST',
  body: JSON.stringify({ email }),
});
if (!forgot.resetUrl) throw new Error('Local smoke test requires RETURN_PASSWORD_RESET_URL=true');
const resetToken = new URL(forgot.resetUrl).searchParams.get('token');
const reset = await request('/auth/reset-password', {
  method: 'POST',
  body: JSON.stringify({ token: resetToken, password: 'ChangedPass456!' }),
});
const finalLogin = await request('/auth/login', {
  method: 'POST',
  body: JSON.stringify({ email, password: 'ChangedPass456!' }),
});

const results = {
  registered: registered.success === true,
  profileEmailMatches: profile.data.email === email,
  profileUpdated: updated.data.first_name === 'Updated',
  refreshRotated: Boolean(rotated.refreshToken),
  reusedTokenCode,
  tokenFamilyRevokedCode,
  passwordReset: reset.success === true,
  loginWithNewPassword: Boolean(finalLogin.accessToken),
};

const expected = {
  ...results,
  registered: true,
  profileEmailMatches: true,
  profileUpdated: true,
  refreshRotated: true,
  reusedTokenCode: 'AUTH_REFRESH_TOKEN_REUSED',
  tokenFamilyRevokedCode: 'AUTH_REFRESH_TOKEN_INVALID',
  passwordReset: true,
  loginWithNewPassword: true,
};
if (JSON.stringify(results) !== JSON.stringify(expected)) {
  throw new Error(`Smoke test assertions failed: ${JSON.stringify(results)}`);
}

console.log(JSON.stringify(results));
