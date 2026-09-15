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
- A banned user immediately loses REST and realtime access; all refresh tokens
  and collaboration tokens are revoked or rejected.
- Ban propagation: when an administrator bans an account, identity-service
  revokes its refresh sessions and sets the Redis key
  `identity:banned:{accountId}` with a lifetime of the access-token TTL, or less
  when a timed ban lapses sooner. Unbanning deletes the key. api-gateway rejects
  any authenticated request whose token subject has the key with
  `423 ACCOUNT_BANNED`, and answers `503 DEPENDENCY_UNAVAILABLE` when it cannot
  read the key. Only identity-service writes these keys; only api-gateway reads
  them. Services behind the gateway rely on this check.
- Admin role does not bypass project membership. This prevents account support
  tools from becoming a document-data backdoor.
- `viewer` collaboration tokens map to Hocuspocus `readonly`; update frames from
  that connection are rejected and audited.
- Authorization failures return 403 without revealing whether an inaccessible
  project/node exists. Owners may receive 404 for their own missing resources.
- Account status changes, password-reset requests, and session revocation are
  immutable audit events containing actor, target, timestamp, request ID, and
  sanitized detail. Never store secrets or tokens in an audit event.
