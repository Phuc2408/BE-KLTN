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
  immediately. The gateway now resolves protected bearer and cookie requests
  through identity-service, checking revocation and current roles before forwarding.
  Internal services must remain unexposed. Existing WebSocket connections still
  follow their own collaboration-token/connection lifecycle.
- Admin role does not bypass project membership. This prevents account support
  tools from becoming a document-data backdoor.
- `viewer` collaboration tokens map to Hocuspocus `readonly`; update frames from
  that connection are rejected and audited.
- Authorization failures return 403 without revealing whether an inaccessible
  project/node exists. Owners may receive 404 for their own missing resources.
- Account status changes, password-reset requests, and session revocation are
  immutable audit events containing actor, target, timestamp, request ID, and
  sanitized detail. Never store secrets or tokens in an audit event.

## Conference review authorization

Updated 2026-11-14. Complete DTOs and operations are in `openapi.yaml`.
Identity roles are `Admin,Staff,Lecturer,Student`; the AIO profile exposes
`academicRole: advisor` for Lecturer and `student` for Student. Staff/Admin
alone do not implicitly receive either academic role. Project memberships are
independent, and local/FTISU roles are always loaded from the identity service.

| Capability | Admin | Assigned Lecturer | Student/group |
|---|---|---|---|
| Create/configure/delete conferences, members, groups, reviewer assignments | Yes | No | No |
| Read conference metadata and PDF | All conferences | Assigned conferences | Current group's papers |
| Receive/regenerate invitation codes | Yes | No | Join existing valid invitation |
| Leave own group | Manage any member | No group management | Yes |
| Attach project/send a new PDF | No in Admin role | No in reviewer role | Group membership and source owner/editor |
| Comment/reply | Only if also an assigned Lecturer | Yes | Current group's PDFs |
| Approve/request changes | Only if also an assigned Lecturer | Explicit latest PDF; current assignment | No |
| Confirm external submission | Only if also an assigned Lecturer | Approved current PDF, explicit action | No |
| Delete comment | Comment author only | Comment author only | Comment author only |
| Source project access | Existing project ACL only | Existing project ACL only | Existing project ACL only |

All currently assigned lecturers must approve the same PDF. Adding/removing
reviewers recalculates status while retaining vote/comment/PDF history. A new
PDF starts its own round. A versionId is mandatory for review and external
confirmation; concurrent late votes cannot approve an unseen PDF.

Student replies do not require another upload or a resolved marker. FINAL
download never changes state. Each conference uses an independent project;
copying source does not copy reviews, votes, groups or submission facts.
See [domain and migration rules](../docs/architecture/conference-review.md) and
[auth provider rollout](../docs/integrations/auth-contract.md).
