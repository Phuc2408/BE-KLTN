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

## Conference academic-role extension

FE implementation reviewed: 2026-10-30. This section records the policy already
used by the FE/mock; conference endpoints still need OpenAPI schemas and backend
implementation. `User.academicRole` is now supplied by FTISU profile mapping. Existing project membership rules
above remain independent of conference roles.

`role: user|admin` is the account role. Optional `academicRole: student|advisor`
is server-assigned; omission has student permissions. Users cannot assign it
through name/profile updates. The account must have `academicRole: advisor` or
`role: admin` to create a conference. Domain/email matching is only a mock fixture.

| Conference capability | Conference advisor | Student/group member | Unrelated administrator |
|---|---|---|---|
| Create a conference | Eligible academic account | No | Yes, as creator of a new conference |
| View conference | Yes | If invited/joined | No implicit access |
| Edit settings/members, regenerate invite, delete conference | Yes | No | No implicit access |
| Read paper/version PDF/comment attachments | All papers in own conference | Own group's papers | No implicit access |
| Submit a PDF version | No, in advisor role | Own group's paper, subject to deadline/state/page limit | No implicit access |
| Add/resolve a comment | On visible papers | On visible papers | No implicit access |
| Delete a comment | Only if its author | Only if its author | No implicit access |
| Approve/request changes/complete | Yes | No | No implicit access |
| List/mark notifications | Own notifications | Own notifications | Own notifications |

Advisor powers require the conference creator ID and current account eligibility;
an old owner ID alone cannot turn a student into an advisor. An invited academic
advisor may still have conference role `student` in a conference they did not create.
Creating or joining a conference does not automatically grant access to its
members' LaTeX projects.

Backend integration must validate conference membership, paper-group visibility
and project rights separately, including by-project lookups and binary downloads.
The current mock by-project lookup lacks the full group-visibility check and must
not become the backend authorization implementation. Invite codes are returned
only to the advisor; regenerate invalidates the previous code. Conference invite
codes and project invitation tokens are distinct mechanisms.

PDF page counts must be computed server-side, and deadline enforcement needs an
explicit conference timezone. See [frontend-workflows.md](frontend-workflows.md)
for payloads, state transitions and mock limitations.
