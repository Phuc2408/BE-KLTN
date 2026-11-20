import { parseIdentityUser } from '../../src/modules/auth/identity-user';

describe('FTISU User schema boundary', () => {
  it('accepts optional fields, opaque ids and nullable email/name', () => {
    expect(parseIdentityUser({})).toEqual({});
    expect(
      parseIdentityUser({
        id: 'ftisu:opaque',
        email: null,
        full_name: null,
        roles: ['Staff'],
        permissions: [],
      }),
    ).toEqual({
      id: 'ftisu:opaque',
      email: null,
      full_name: null,
      roles: ['Staff'],
      permissions: [],
    });
  });
  it('strips credentials and AIO-only fields from upstream account data', () => {
    expect(
      parseIdentityUser({
        id: 'ftisu:opaque',
        access_token: 'never-forward',
        refresh_token: 'never-forward',
        role: 'admin',
      }),
    ).toEqual({ id: 'ftisu:opaque' });
  });
  it.each([
    { id: 123 },
    { email: false },
    { full_name: [] },
    { roles: ['SuperAdmin'] },
    { roles: 'Student' },
    { permissions: [1] },
  ])('rejects malformed provider fields %j', (input) => {
    expect(() => parseIdentityUser(input)).toThrow('FTISU returned a User that does not match the schema.');
  });
});
