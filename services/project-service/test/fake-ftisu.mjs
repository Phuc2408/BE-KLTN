import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';

/** Loopback-only OIDC fixture. No real FTISU credentials or requests. */
export async function fakeFtisu(jwt) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const key = {
    ...publicKey.export({ format: 'jwk' }),
    kid: 'test-es256',
    alg: 'ES256',
    use: 'sig',
  };
  const codes = new Map(),
    access = new Map(),
    refresh = new Map();
  const clientId = 'isolated-ftisu-client',
    clientSecret = 'isolated-ftisu-secret';
  let issuer,
    revocations = 0,
    refreshes = 0;
  const tokens = (user, nonce) => {
    const accessToken = jwt.sign({ roles: user.roles, jti: randomUUID() }, privateKey, {
      algorithm: 'ES256',
      keyid: key.kid,
      issuer,
      audience: clientId,
      subject: user.sub,
      expiresIn: 900,
    });
    const refreshToken = randomUUID();
    access.set(accessToken, user);
    refresh.set(refreshToken, { user, accessToken });
    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      token_type: 'Bearer',
      expires_in: 900,
      scope: 'openid profile email',
      ...(nonce
        ? {
            id_token: jwt.sign({ nonce }, privateKey, {
              algorithm: 'ES256',
              keyid: key.kid,
              issuer,
              audience: clientId,
              subject: user.sub,
              expiresIn: 900,
            }),
          }
        : {}),
    };
  };
  const server = createServer(async (request, response) => {
    const send = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    try {
      const path = new URL(request.url, issuer).pathname;
      if (path === '/.well-known/openid-configuration')
        return send(200, {
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          userinfo_endpoint: `${issuer}/userinfo`,
          revocation_endpoint: `${issuer}/revoke`,
          jwks_uri: `${issuer}/jwks`,
        });
      if (path === '/jwks') return send(200, { keys: [key] });
      if (path === '/userinfo' || path === '/api/v1/auth/me') {
        const user = access.get(request.headers.authorization?.replace(/^Bearer /, ''));
        if (!user) return send(401, { error: 'invalid_token' });
        return send(
          200,
          path === '/userinfo'
            ? user
            : {
                success: true,
                data: {
                  id: user.sub,
                  email: user.email,
                  full_name: user.name,
                  roles: user.roles,
                },
              },
        );
      }
      let raw = '';
      for await (const chunk of request) raw += chunk;
      assert.equal(
        request.headers.authorization,
        `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
      );
      const form = new URLSearchParams(raw);
      if (path === '/token') {
        if (form.get('grant_type') === 'authorization_code') {
          const code = codes.get(form.get('code'));
          codes.delete(form.get('code'));
          assert.ok(code, 'Unknown or reused authorization code');
          assert.equal(form.get('redirect_uri'), 'http://localhost:5173/api/auth/ftisu/callback');
          assert.equal(
            createHash('sha256').update(form.get('code_verifier')).digest('base64url'),
            code.challenge,
          );
          return send(200, tokens(code.user, code.nonce));
        }
        const current = refresh.get(form.get('refresh_token'));
        if (!current) return send(400, { error: 'invalid_grant' });
        refresh.delete(form.get('refresh_token'));
        refreshes++;
        access.delete(current.accessToken);
        return send(200, tokens(current.user));
      }
      if (path === '/revoke') {
        const current = refresh.get(form.get('token'));
        if (current) {
          access.delete(current.accessToken);
          refresh.delete(form.get('token'));
        }
        revocations++;
        return send(200, {});
      }
      return send(404, {});
    } catch {
      send(400, { error: 'invalid_request' });
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  issuer = `http://127.0.0.1:${server.address().port}`;
  return {
    issuer,
    clientId,
    clientSecret,
    get revocations() {
      return revocations;
    },
    get refreshes() {
      return refreshes;
    },
    authorize(url, user) {
      const destination = new URL(url);
      assert.equal(destination.origin, issuer);
      assert.equal(destination.pathname, '/authorize');
      assert.equal(destination.searchParams.get('client_id'), clientId);
      assert.equal(destination.searchParams.get('code_challenge_method'), 'S256');
      const code = randomUUID();
      codes.set(code, {
        user,
        nonce: destination.searchParams.get('nonce'),
        challenge: destination.searchParams.get('code_challenge'),
      });
      return new URLSearchParams({
        code,
        state: destination.searchParams.get('state'),
        iss: issuer,
      });
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
