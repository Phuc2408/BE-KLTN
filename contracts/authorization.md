# Authorization contract

Authentication identifies a user. Authorization is evaluated against the
project membership stored by the backend on every REST request and WebSocket
connection. IDs, roles, and awareness data sent by a browser are not authority.

| Capability | Owner | Editor | Viewer | Admin |
|---|:---:|:---:|:---:|:---:|
| Read project/tree/files/assets | Yes | Yes | Yes | No implicit access |
| Edit text through REST or Yjs | Yes | Yes | No | No implicit access |
| Create/rename/delete nodes and upload assets | Yes | Yes | No | No implicit access |
| Compile, AI, and research tools for project content | Yes | Yes | No | No implicit access |
| Rename/archive/trash project | Yes | No | No | No implicit access |
| Clone a visible project | Yes | Yes | Yes | No implicit access |
| Invite/revoke users and change member roles | Yes | No | No | No implicit access |
| Remove a member | Yes | No | No | No implicit access |
| Delete project | Yes | No | No | No implicit access |
| Manage accounts and view account audit log | No | No | No | Yes |

Rules and invariants:

- An owner cannot be demoted or removed. Ownership transfer is not part of v1.
- An invitation can grant only `editor` or `viewer`.
- Accepting an invitation requires a signed-in account whose normalized email
  matches the invitation email.
- Banning revokes every refresh token at once, so a banned user can obtain no
  new access or collaboration token. identity-service routes reject the account
  immediately. Other services verify only the token signature, so an access
  token issued before the ban keeps working until it expires, at most the
  access-token TTL (15 minutes locally). This delay is accepted for v1.
- Admin role does not bypass project membership. This prevents account support
  tools from becoming a document-data backdoor.
- `viewer` collaboration tokens map to Hocuspocus `readonly`; update frames from
  that connection are rejected and audited.
- Authorization failures return 403 without revealing whether an inaccessible
  project/node exists. Owners may receive 404 for their own missing resources.
- Account status changes, password-reset requests, and session revocation are
  immutable audit events containing actor, target, timestamp, request ID, and
  sanitized detail. Never store secrets or tokens in an audit event.
