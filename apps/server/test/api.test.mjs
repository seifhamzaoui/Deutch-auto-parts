import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { io } from 'socket.io-client';

const base = process.env.TEST_URL;
const db = new PrismaClient();
const api = async (method, path, { token, body } = {}) => {
  const r = await fetch(`${base}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, data: text ? JSON.parse(text) : null };
};
const login = (username, password) => api('POST', '/login', { body: { username, password } });
const connect = (token) => io(base, { auth: { token }, reconnection: false, forceNew: true });
const next = (s, ev) =>
  new Promise((ok, ko) => {
    const t = setTimeout(() => ko(new Error(`événement absent : ${ev}`)), 5000);
    s.once(ev, (v) => { clearTimeout(t); ok(v); });
  });

const P = 'motdepasse1';
let owner, ali, aliId;
test.after(() => db.$disconnect());

test('première configuration : un seul propriétaire, même en simultané', async () => {
  assert.equal((await api('GET', '/info')).data.needsSetup, true);
  const rs = await Promise.all(
    ['patron', 'intrus'].map((username) => api('POST', '/setup', { body: { username, fullName: 'X', password: P } })),
  );
  assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409]);
  owner = rs.find((r) => r.status === 201).data.token;
  assert.equal((await api('GET', '/info')).data.needsSetup, false);
});

test('création et connexion d’un employé, sans fuite de hash', async () => {
  const body = { username: ' Ali ', fullName: 'Ali', password: P, permissions: ['SALES'] };
  const r = await api('POST', '/users', { token: owner, body });
  assert.equal(r.status, 201);
  assert.equal(r.data.username, 'ali');
  assert.ok(!JSON.stringify(r.data).toLowerCase().includes('hash'));
  aliId = r.data.id;
  assert.equal((await api('POST', '/users', { token: owner, body })).status, 409);
  const l = await login('ALI', P);
  assert.equal(l.status, 200);
  ali = l.data.token;
});

test('un employé ne peut ni voir les comptes ni augmenter ses droits', async () => {
  assert.equal((await api('GET', '/users', { token: ali })).status, 403);
  assert.equal((await api('PATCH', `/users/${aliId}`, { token: ali, body: { permissions: [] } })).status, 403);
  assert.equal((await api('GET', '/users')).status, 401);
  assert.equal((await api('GET', '/me', { token: 'faux' })).status, 401);
});

test('données invalides refusées', async () => {
  const body = { username: 'karim', fullName: 'K', password: P, permissions: [] };
  for (const bad of [{ role: 'OWNER' }, { permissions: ['JOURNAL'] }, { password: 'court' }]) {
    assert.equal((await api('POST', '/users', { token: owner, body: { ...body, ...bad } })).status, 400);
  }
});

test('le compte propriétaire ne peut pas être désactivé', async () => {
  const me = (await api('GET', '/me', { token: owner })).data;
  assert.equal((await api('PATCH', `/users/${me.id}`, { token: owner, body: { active: false } })).status, 404);
});

test('synchronisation : les autres postes sont prévenus, les anonymes sont rejetés', async () => {
  const s = connect(ali);
  await next(s, 'ready');
  const changed = next(s, 'changed');
  await api('PATCH', `/users/${aliId}`, { token: owner, body: { permissions: ['SALES', 'CLIENTS'] } });
  assert.equal(await changed, 'users');
  s.close();
  const anon = connect('faux');
  await next(anon, 'disconnect');
});

test('changement de mot de passe : les autres sessions sont fermées', async () => {
  const other = (await login('ali', P)).data.token;
  const change = (currentPassword) =>
    api('POST', '/me/password', { token: ali, body: { currentPassword, newPassword: 'nouveau-passe' } });
  assert.equal((await change('mauvais')).status, 400);
  assert.equal((await change(P)).status, 204);
  assert.equal((await api('GET', '/me', { token: ali })).status, 200);
  assert.equal((await api('GET', '/me', { token: other })).status, 401);
});

test('désactivation : accès coupé immédiatement', async () => {
  const s = connect(ali);
  await next(s, 'ready');
  const gone = next(s, 'disconnect');
  await api('PATCH', `/users/${aliId}`, { token: owner, body: { active: false } });
  await gone;
  assert.equal((await api('GET', '/me', { token: ali })).status, 401);
  assert.equal((await login('ali', 'nouveau-passe')).status, 401);
});

test('déconnexion', async () => {
  const t = (await login('patron', P)).data?.token ?? (await login('intrus', P)).data.token;
  assert.equal((await api('POST', '/logout', { token: t })).status, 204);
  assert.equal((await api('GET', '/me', { token: t })).status, 401);
});

test('blocage après 5 échecs, même en parallèle', async () => {
  const rs = await Promise.all(Array.from({ length: 8 }, () => login('inconnu', 'x')));
  assert.equal(rs.filter((r) => r.status === 401).length, 5);
  assert.equal(rs.filter((r) => r.status === 429).length, 3);
});

test('base : deux ventes simultanées de la dernière pièce, les deux sont comptées', async () => {
  const p = await db.product.create({ data: { designation: 'Pompe à eau', quantity: 1 } });
  const sell = () => db.product.update({ where: { id: p.id }, data: { quantity: { decrement: 1 } } });
  const rs = await Promise.allSettled([sell(), sell()]);
  assert.equal(rs.filter((r) => r.status === 'fulfilled').length, 2);
  assert.equal((await db.product.findUnique({ where: { id: p.id } })).quantity, -1);
});

test('base : l’historique ne peut être ni modifié ni supprimé', async () => {
  assert.ok((await db.auditLog.count()) > 0);
  await assert.rejects(db.auditLog.deleteMany());
  await assert.rejects(db.auditLog.updateMany({ data: { action: 'X' } }));
});
