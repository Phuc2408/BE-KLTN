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

async function expectedFailure(path, options = {}) {
  try {
    await request(path, options);
    return 'UNEXPECTED_SUCCESS';
  } catch (error) {
    return error.response?.code ?? 'UNEXPECTED_ERROR';
  }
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

// Administrator flows need a pre-promoted account: `npm run admin:grant -- <email>`.
const adminEmail = process.env.IDENTITY_ADMIN_EMAIL;
const adminPassword = process.env.IDENTITY_ADMIN_PASSWORD;
let admin = { skipped: true };

if (adminEmail && adminPassword) {
  const adminLogin = await request('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: adminEmail, password: adminPassword }),
  });
  const adminAuth = { authorization: `Bearer ${adminLogin.accessToken}` };

  const nonAdminCode = await expectedFailure('/admin/stats', {
    headers: { authorization: `Bearer ${finalLogin.accessToken}` },
  });
  const stats = await request('/admin/stats', { headers: adminAuth });
  const found = await request(`/admin/users?search=${encodeURIComponent(email)}`, {
    headers: adminAuth,
  });
  const target = found.users.find((user) => user.email === email);

  const selfBanCode = await expectedFailure(`/admin/users/${adminLogin.userId}/status`, {
    method: 'PATCH',
    headers: adminAuth,
    body: JSON.stringify({ status: 'banned' }),
  });
  // Postgres matches uuids case-insensitively; an uppercased own id must not slip past.
  const uppercaseSelfBanCode = await expectedFailure(
    `/admin/users/${adminLogin.userId.toUpperCase()}/status`,
    { method: 'PATCH', headers: adminAuth, body: JSON.stringify({ status: 'banned' }) },
  );
  const unknownUserCode = await expectedFailure('/admin/users/not-a-uuid/status', {
    method: 'PATCH',
    headers: adminAuth,
    body: JSON.stringify({ status: 'banned' }),
  });
  const pastDeadlineCode = await expectedFailure(`/admin/users/${target.id}/status`, {
    method: 'PATCH',
    headers: adminAuth,
    body: JSON.stringify({ status: 'banned', bannedUntil: '2020-01-01T00:00:00.000Z' }),
  });

  await request(`/admin/users/${target.id}/status`, {
    method: 'PATCH',
    headers: adminAuth,
    body: JSON.stringify({ status: 'banned', reason: 'Smoke test ban' }),
  });
  const bannedLoginCode = await expectedFailure('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'ChangedPass456!' }),
  });

  await request(`/admin/users/${target.id}/revoke-sessions`, {
    method: 'POST',
    headers: adminAuth,
  });
  const adminReset = await request(`/admin/users/${target.id}/password-reset`, {
    method: 'POST',
    headers: adminAuth,
  });

  await request(`/admin/users/${target.id}/status`, {
    method: 'PATCH',
    headers: adminAuth,
    body: JSON.stringify({ status: 'active' }),
  });
  const unbannedLogin = await request('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'ChangedPass456!' }),
  });

  const firstPage = await request('/admin/audit-logs?limit=1', { headers: adminAuth });
  const secondPage = firstPage.nextCursor
    ? await request(
        `/admin/audit-logs?limit=1&cursor=${encodeURIComponent(firstPage.nextCursor)}`,
        { headers: adminAuth },
      )
    : { logs: [] };
  const badCursorCode = await expectedFailure('/admin/audit-logs?cursor=bogus', {
    headers: adminAuth,
  });

  admin = {
    skipped: false,
    nonAdminCode,
    statsCounted: stats.totalUsers >= 1 && stats.administrators >= 1,
    userFound: Boolean(target),
    selfBanCode,
    uppercaseSelfBanCode,
    unknownUserCode,
    pastDeadlineCode,
    bannedLoginCode,
    adminResetTarget: adminReset.sentTo === email,
    unbanRestoresLogin: Boolean(unbannedLogin.accessToken),
    auditPageSize: firstPage.logs.length,
    auditPaginates: Boolean(firstPage.nextCursor) && secondPage.logs[0]?.id !== firstPage.logs[0]?.id,
    auditHidesSecrets: firstPage.logs.every((log) => !JSON.stringify(log).includes('token')),
    badCursorCode,
  };
}

const results = {
  registered: registered.success === true,
  profileEmailMatches: profile.data.email === email,
  profileUpdated: updated.data.first_name === 'Updated',
  refreshRotated: Boolean(rotated.refreshToken),
  reusedTokenCode,
  tokenFamilyRevokedCode,
  passwordReset: reset.success === true,
  loginWithNewPassword: Boolean(finalLogin.accessToken),
  admin,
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
  admin: admin.skipped
    ? { skipped: true }
    : {
        skipped: false,
        nonAdminCode: 'ADMIN_REQUIRED',
        statsCounted: true,
        userFound: true,
        selfBanCode: 'ACCOUNT_STATE_CONFLICT',
        uppercaseSelfBanCode: 'ACCOUNT_STATE_CONFLICT',
        unknownUserCode: 'USER_NOT_FOUND',
        pastDeadlineCode: 'VALIDATION_FAILED',
        bannedLoginCode: 'ACCOUNT_BANNED',
        adminResetTarget: true,
        unbanRestoresLogin: true,
        auditPageSize: 1,
        auditPaginates: true,
        auditHidesSecrets: true,
        badCursorCode: 'VALIDATION_FAILED',
      },
};
if (JSON.stringify(results) !== JSON.stringify(expected)) {
  throw new Error(`Smoke test assertions failed: ${JSON.stringify(results)}`);
}

console.log(JSON.stringify(results));
