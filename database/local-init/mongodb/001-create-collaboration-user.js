const databaseName = process.env.COLLABORATION_MONGO_DB;
const username = process.env.COLLABORATION_MONGO_USER;
const password = process.env.COLLABORATION_MONGO_PASSWORD;

if (!databaseName || !username || !password) {
  throw new Error('Collaboration MongoDB initialization variables are required');
}

const collaborationDatabase = db.getSiblingDB(databaseName);

collaborationDatabase.createUser({
  user: username,
  pwd: password,
  roles: [{ role: 'readWrite', db: databaseName }],
});

collaborationDatabase.createCollection('yjs_snapshots');
collaborationDatabase.createCollection('yjs_updates');

collaborationDatabase.yjs_snapshots.createIndex(
  { documentName: 1 },
  { unique: true, name: 'document_name_unique' },
);

collaborationDatabase.yjs_updates.createIndex(
  { documentName: 1, sequence: 1 },
  { unique: true, name: 'document_sequence_unique' },
);

collaborationDatabase.yjs_updates.createIndex(
  { createdAt: 1 },
  { name: 'created_at' },
);
