/** Reproducible additive contract update from the pinned official FTISU schema. */
import { readFileSync, writeFileSync } from 'node:fs';
import YAML from 'yaml';
const doc = YAML.parseDocument(readFileSync('openapi.yaml', 'utf8'));
const source = JSON.parse(readFileSync('reference/ftisu-auth.openapi.json', 'utf8'));
const ids = [];
const ref = name => ({ $ref: `#/components/schemas/${name}` });
const str = { type: 'string' }, integer = { type: 'integer' }, bool = { type: 'boolean' };
const nullable = schema => ({ anyOf: [schema, { type: 'null' }] });
const array = items => ({ type: 'array', items });
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', required, properties });
const schema = (name, value) => doc.setIn(['components', 'schemas', name], doc.createNode(value, {aliasDuplicateObjects:false}));
const json = value => ({ 'application/json': { schema: value } });
const response = (value, description = 'Success') => ({ description, content: json(value) });
const envelope = value => object({ success: { const: true }, data: value });
const rewrite = value => JSON.parse(JSON.stringify(value).replaceAll('#/components/schemas/', '#/components/schemas/FtisuContract'));
for (const [name, value] of Object.entries(source.components.schemas)) if (name !== 'OAuthError') schema(`FtisuContract${name}`, rewrite(value));
doc.deleteIn(['components','schemas','FtisuContractOAuthError']);
doc.setIn(['paths','/auth/ftisu/me','get','responses','200'],doc.createNode(response(envelope(ref('FtisuContractUser')),'Scope-limited FTISU User; opaque id and nullable email/name.'),{aliasDuplicateObjects:false}));
doc.setIn(['paths','/auth/ftisu/verify','get','responses','200'],doc.createNode(response(envelope(object({active:bool,status:{enum:['valid','expired','revoked','invalid']}},['active'])),'Token status only; no provider credentials.'),{aliasDuplicateObjects:false}));
doc.setIn(['components','securitySchemes','clientBasic'], { type:'http',scheme:'basic' });
doc.setIn(['components','securitySchemes','localCookie'], {type:'apiKey',in:'cookie',name:'aio_session'});
doc.setIn(['security'], [{bearerAuth:[]},{ftisuCookie:[]},{localCookie:[]}]);
const extraTags = [{name:'AuthContract',description:'FTISU-compatible local auth wire schema; provider tokens stay server-side in browser flows.'},
  {name:'Conferences',description:'Admin management, assigned lecturers, group-owned PDF review.'}];
for (const tag of extraTags) if (!doc.toJS().tags.some(item=>item.name===tag.name)) doc.addIn(['tags'],tag);
for (const [path, item] of Object.entries(source.paths).filter(([path])=>path.startsWith('/api/v1/auth/'))) {
  const route = path.slice(4), method = Object.keys(item)[0], action = route.split('/').at(-1);
  const operation = rewrite(item[method]);
  operation.tags = ['AuthContract']; operation.operationId = `contract${action.split('-').map(s=>s[0].toUpperCase()+s.slice(1)).join('')}`;
  operation.description = `Local provider uses the pinned FTISU request/response schema. AUTH_PROVIDER=ftisu disables local password issuance. ${operation.description ?? ''}`;
  operation.security ??= [];
  if (action === 'me' || action === 'change-password') operation.security.push({localCookie:[]});
  let result = envelope(ref('FtisuContractMessage'));
  if (action === 'login') result = envelope({allOf:[ref('FtisuContractTokenSet'),object({user:ref('FtisuContractUser')})]});
  if (action === 'refresh') result = envelope(ref('FtisuContractTokenSet'));
  if (action === 'me') result = envelope(ref('FtisuContractUser'));
  if (action === 'forgot-password') result = ref('FtisuContractMessage'); // Published per-endpoint exception.
  if (action === 'verify') result = envelope(object({active:bool,status:{enum:['valid','expired','revoked','invalid']},token_type:str,client_id:str,sub:str,scope:str,exp:integer,iat:integer},['active','status']));
  operation.responses['200'] = response(result);
  for (const status of ['400','401','403','409','429','503']) operation.responses[status] ??= response(ref('FtisuContractErrorEnvelope'),'Authentication error');
  doc.setIn(['paths',route,method],doc.createNode(operation, {aliasDuplicateObjects:false})); ids.push(operation.operationId);
}

function add(path, method, id, result, input, description, status=200, type='application/json') {
  const parameters = [...path.matchAll(/\{(\w+)\}/g)].map(([,name])=>({name,in:'path',required:true,schema: name.endsWith('Id') ? {...str,format:'uuid'} : str}));
  const operation = {tags:[path.startsWith('/auth') || path.startsWith('/v1') ? 'AuthContract':'Conferences'],operationId:id,
    summary:id.replace(/([A-Z])/g,' $1'),description, ...(parameters.length?{parameters}:{}),
    ...(input?{requestBody:{required:true,content:{[type]:{schema:input}}}}:{}),
    responses:{[status]:response(result),'401':{$ref:'#/components/responses/Unauthorized'},'403':{$ref:'#/components/responses/Forbidden'},'409':response(ref('ErrorResponse'),'State, version or membership conflict')}};
  doc.setIn(['paths',path,method],doc.createNode(operation, {aliasDuplicateObjects:false})); ids.push(id); return operation;
}
const empty = {type:'object'}, emails = object({emails:array(str)}), version = object({versionId:{...str,format:'uuid'}});
add('/auth/config','get','getAuthConfiguration',object({provider:{enum:['local','ftisu']},local_client_id:str,uit_email_enabled:bool}),null,'Public provider capabilities; never contains a client secret.').security=[];
add('/auth/local/session','get','getLocalBrowserSession',envelope(ref('User')),null,'Opaque HttpOnly session; never returns tokens.').security=[{localCookie:[]}];
add('/auth/local/refresh','post','refreshLocalBrowserSession',envelope(ref('User')),null,'Requires allowed Origin. Validates the active server-side session family.').security=[{localCookie:[]}];
add('/auth/local/logout','post','logoutLocalBrowserSession',envelope(ref('FtisuContractMessage')),null,'Requires allowed Origin. Revokes family and clears cookies.').security=[{localCookie:[]}];
add('/auth/ftisu/link/start','post','startFtisuAccountLink',envelope(object({authorizationUrl:str})),object({next:str},[]),'Requires an active local login and allowed Origin. Callback proves both identities and matching verified email, retaining the AIO UUID and projects.');
add('/v1/oauth/jwks','get','getLocalAuthJwks',object({keys:array(object({kty:str,crv:str,x:str,y:str,kid:str,use:str,alg:str}))}),null,'Local ES256 public verification keys only. Local mode does not implement an OAuth authorization server.').security=[];

schema('ConferenceRole',{enum:['admin','advisor','student']});
schema('PaperStatus',{enum:['draft','submitted','changes_requested','approved','completed']});
schema('ConferencePerson',object({id:{...str,format:'uuid'},name:str,email:str}));
schema('ConferenceReviewer',object({email:str,accountId:nullable({...str,format:'uuid'}),name:str}));
schema('PaperReview',object({versionId:str,reviewer:ref('ConferencePerson'),decision:{enum:['approved','changes_requested']},note:str,decidedAt:{...str,format:'date-time'},currentlyAssigned:bool}));
schema('ExternalSubmission',object({versionId:str,confirmedAt:{...str,format:'date-time'},confirmedBy:ref('ConferencePerson')}));
const settings = {name:str,description:str,website:str,deadline:nullable({...str,format:'date'}),maxPages:nullable(integer),templateId:str,templateName:str,templateContent:str};
schema('ConferenceSettings',object(settings,['name']));
schema('ConferenceCreate',object({...settings,memberEmails:array(str),reviewerEmails:array(str)},['name']));
schema('Conference',object({id:str,...settings,inviteCode:nullable(str),advisor:ref('ConferencePerson'),createdBy:ref('ConferencePerson'),reviewers:array(ref('ConferenceReviewer')),memberEmails:array(str),createdAt:str}));
schema('ConferenceSummary',{allOf:[ref('Conference'),object({paperCount:integer,pendingCount:integer,approvedCount:integer,currentUserRole:ref('ConferenceRole')})]});
schema('ConferenceGroup',object({id:str,conferenceId:str,name:str,memberEmails:array(str),inviteCode:nullable(str),createdAt:str}));
schema('PaperVersion',object({id:str,number:integer,fileName:str,size:integer,pageCount:nullable(integer),note:str,submittedAt:str,submittedBy:ref('ConferencePerson')}));
schema('CommentAttachment',object({id:str,name:str,mimeType:str,size:integer}));
schema('PaperComment',object({id:str,versionId:str,page:integer,x:{type:'number'},y:{type:'number'},text:str,attachments:array(ref('CommentAttachment')),author:ref('ConferencePerson'),authorRole:ref('ConferenceRole'),createdAt:str,resolved:bool,parentId:nullable(str)}));
schema('PaperEvent',object({id:str,type:{enum:['created','submitted','changes_requested','approved','completed','legacy_downloaded']},at:str,by:ref('ConferencePerson'),note:str,versionNumber:nullable(integer)}));
schema('Paper',object({id:str,conferenceId:str,groupId:str,projectId:str,title:str,groupName:str,memberEmails:array(str),status:ref('PaperStatus'),versions:array(ref('PaperVersion')),comments:array(ref('PaperComment')),history:array(ref('PaperEvent')),approvedVersionId:nullable(str),reviews:array(ref('PaperReview')),externalSubmissions:array(ref('ExternalSubmission')),createdAt:str,updatedAt:str}));
schema('ConferenceDetail',object({conference:ref('Conference'),groups:array(ref('ConferenceGroup')),papers:array(ref('Paper')),ungroupedEmails:array(str),currentUserRole:ref('ConferenceRole')}));
schema('PaperDetail',object({conference:ref('Conference'),paper:ref('Paper'),currentUserRole:ref('ConferenceRole')}));
schema('PaperByProject',object({conference:nullable(ref('Conference')),paper:nullable(ref('Paper')),currentUserRole:nullable(ref('ConferenceRole'))}));
schema('PaperLink',object({projectId:str,paperId:str,paperTitle:str,status:ref('PaperStatus'),conferenceId:str,conferenceName:str,groupName:str}));
schema('ConferenceInvite',object({conferenceId:str,name:str,advisorName:str,deadline:nullable(str),alreadyMember:bool,groupName:nullable(str)}));
schema('ReviewNotification',object({id:str,title:str,body:str,href:str,createdAt:str,read:bool}));
add('/conferences','get','listConferences',object({conferences:array(ref('ConferenceSummary'))}),null,'Admin sees all, assigned lecturers see assigned conferences, students see memberships.');
add('/conferences','post','createConference',ref('Conference'),ref('ConferenceCreate'),'Admin only. Creates independent conference and reviewer list.',201);
add('/conferences/{conferenceId}','get','getConference',ref('ConferenceDetail'),null,'Admin and assigned lecturers see all PDF groups; students see their own group. Only Admin receives invite codes.');
add('/conferences/{conferenceId}','patch','updateConference',ref('Conference'),ref('ConferenceSettings'),'Admin only.');
add('/conferences/{conferenceId}','delete','deleteConference',empty,null,'Admin only. Project source is retained.');
add('/conferences/{conferenceId}/invite-code','post','regenerateConferenceInvite',ref('Conference'),null,'Admin only. Old invitation becomes invalid.');
add('/conferences/{conferenceId}/members','put','setConferenceMembers',ref('Conference'),emails,'Admin only. Removing a student removes current group membership.');
add('/conferences/{conferenceId}/reviewers','put','setConferenceReviewers',ref('Conference'),emails,'Admin only, at least one reviewer. Recompute all current PDFs using all currently assigned lecturers; preserve history and remaining votes.');
add('/conferences/invites/{code}','get','getConferenceInvite',ref('ConferenceInvite'),null,'Authenticated invitation preview.');
add('/conferences/invites/{code}/join','post','joinConferenceInvite',object({conferenceId:str}),null,'Student joins the conference and optional group; cannot belong to two groups in one conference.');
add('/conferences/{conferenceId}/groups','post','createConferenceGroup',ref('ConferenceGroup'),object({name:str}),'Admin only.',201);
add('/conferences/{conferenceId}/groups/{groupId}','patch','renameConferenceGroup',ref('ConferenceGroup'),object({name:str}),'Admin only.');
add('/conferences/{conferenceId}/groups/{groupId}','delete','deleteConferenceGroup',empty,null,'Admin only. Group must contain no papers.');
add('/conferences/{conferenceId}/groups/{groupId}/invite-code','post','regenerateGroupInvite',ref('ConferenceGroup'),null,'Admin only.');
add('/conferences/{conferenceId}/groups/{groupId}/members','post','addGroupMembers',ref('ConferenceGroup'),emails,'Admin only.');
add('/conferences/{conferenceId}/groups/{groupId}/members/{email}','delete','removeGroupMember',ref('ConferenceGroup'),null,'Admin can remove anyone; a student may leave their own group.');
add('/conferences/{conferenceId}/groups/{groupId}/remind','post','remindConferenceGroup',object({notified:integer}),object({note:str},[]),'Admin only.');
add('/conferences/{conferenceId}/papers','post','createConferencePaper',ref('Paper'),object({projectId:{...str,format:'uuid'},title:str},['projectId']),'Student group plus source owner/editor required. One project can belong to only one paper; copy content into another project for another conference.',201);
add('/papers/links','get','listPaperLinks',object({links:array(ref('PaperLink'))}),null,'Only visible papers.');
add('/papers/by-project/{projectId}','get','getPaperByProject',ref('PaperByProject'),null,'Returns nulls when no accessible paper is attached. Source ACL remains independent.');
add('/papers/{paperId}','get','getPaper',ref('PaperDetail'),null,'Current group, assigned lecturer or Admin. Does not grant source access.');
add('/papers/{paperId}','patch','renamePaper',ref('Paper'),object({title:str}),'Student author group only.');
add('/papers/{paperId}','delete','removePaper',empty,null,'Admin or student group before approval. Retains source project.');
add('/papers/{paperId}/versions','post','submitPaperVersion',ref('Paper'),object({pdf:{...str,format:'binary'},note:str,pageCount:integer},['pdf']),'Student group and source owner/editor. Immutable PDF, fresh independent review round. Failed upload preserves current PDF and votes; server counts pages.',201,'multipart/form-data');
const pdf = add('/papers/{paperId}/versions/{versionId}/pdf','get','downloadPaperVersion',empty,null,'Download has no status side effect.');
pdf.responses['200']={description:'Immutable PDF download.',content:{'application/pdf':{schema:{...str,format:'binary'}}}};
doc.setIn(['paths','/papers/{paperId}/versions/{versionId}/pdf','get'],doc.createNode(pdf, {aliasDuplicateObjects:false}));
add('/papers/{paperId}/comments','post','addPaperComment',ref('PaperComment'),object({versionId:str,parentId:str,page:integer,x:{type:'number'},y:{type:'number'},text:str,images:array({...str,format:'binary'})},['versionId','page','x','y']),'Assigned lecturer or current student group. Replies inherit parent PDF pin, same paper/version. No mandatory resolution workflow.',201,'multipart/form-data');
add('/papers/{paperId}/comments/{commentId}','patch','setPaperCommentResolved',ref('PaperComment'),object({resolved:bool}),'Compatibility cosmetic marker only; never gates approval.');
add('/papers/{paperId}/comments/{commentId}','delete','deletePaperComment',empty,null,'Comment author only.');
const image = add('/papers/{paperId}/attachments/{attachmentId}','get','downloadPaperCommentImage',empty,null,'Same PDF access rules. Raster attachments only, served as downloads.');
image.responses['200']={description:'Raster image bytes.',content:{'application/octet-stream':{schema:{...str,format:'binary'}}}};
doc.setIn(['paths','/papers/{paperId}/attachments/{attachmentId}','get'],doc.createNode(image, {aliasDuplicateObjects:false}));
add('/papers/{paperId}/review','post','reviewPaperVersion',ref('Paper'),object({versionId:str,decision:{enum:['approved','changes_requested']},note:str},['versionId','decision']),'Assigned lecturer only, explicit latest versionId. All current lecturers must approve the same PDF. Stale vote returns PAPER_VERSION_STALE (409).');
add('/papers/{paperId}/external-submissions','post','confirmExternalSubmission',ref('Paper'),version,'Assigned lecturer explicitly confirms actual external submission of the approved latest PDF. Idempotent per PDF.');
add('/papers/{paperId}/complete','post','completePaperLegacy',ref('Paper'),version,'Compatibility alias for explicit external-submission confirmation. Never call after downloading.').deprecated=true;
doc.setIn(['paths','/papers/{paperId}/complete','post','deprecated'],true);
add('/notifications','get','listReviewNotifications',object({notifications:array(ref('ReviewNotification'))}),null,'Current account notifications.');
add('/notifications/read','post','markReviewNotificationsRead',empty,object({ids:nullable(array(str))},[]),'Omit ids or use null to mark all read.');
// AIO profile extensions are intentionally separate from FTISU User/subject.
for(const [name,value] of Object.entries({full_name:nullable(str),roles:array({enum:['Admin','Staff','Lecturer','Student']}),authProvider:{enum:['local','ftisu']}})) doc.setIn(['components','schemas','User','properties',name],value);
for(const path of ['/auth/login','/auth/register','/auth/refresh','/auth/logout','/auth/forgot-password','/auth/reset-password']) {
  for(const method of Object.keys(doc.toJS().paths[path] ?? {})) doc.setIn(['paths',path,method,'deprecated'],true);
}
for(const path of ['/auth/config','/v1/oauth/jwks']) doc.setIn(['paths',path,'get','security'],[]);
for(const [path,method] of [['/auth/local/session','get'],['/auth/local/refresh','post'],['/auth/local/logout','post']]) {
  doc.setIn(['paths',path,method,'security'],[{localCookie:[]}]);
}
writeFileSync('openapi.yaml', doc.toString({lineWidth:120}));
// Keep the existing exact operation-count invariant, extending the explicit list.
const validatorPath='scripts/validate-contracts.mjs';
let validator=readFileSync(validatorPath,'utf8');
const missing=[...ids,'createRevisionJob','sendRevisionFeedback','getRevisionJob','cancelRevisionJob','streamRevisionJob'].filter(id=>!validator.includes(`'${id}'`));
if(missing.length) validator=validator.replace('const requiredFrontendOperations = [',`const requiredFrontendOperations = [\n  ${missing.map(id=>`'${id}'`).join(', ')},`);
writeFileSync(validatorPath,validator);
console.log(`Synchronized ${ids.length} auth/review operations.`);
