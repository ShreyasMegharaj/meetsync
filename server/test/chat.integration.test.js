const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { io } = require('socket.io-client');

const server = new URL(process.env.MEETSYNC_TEST_URL || 'http://localhost:5417');
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(server.hostname), 'Use an isolated local MeetSync server');

const password = 'meetsync-local-test';
const suffix = randomUUID().slice(0, 8);
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII=';

async function request(path, { method = 'GET', token, data, status = 200 } = {}) {
  const response = await fetch(new URL(`/api${path}`, server), {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: data === undefined ? undefined : JSON.stringify(data),
    signal: AbortSignal.timeout(10000),
  });
  const body = await response.json();
  assert.ok([status].flat().includes(response.status), `${method} ${path}: ${response.status} ${body.message || ''}`);
  return body;
}

async function register(name) {
  const username = `${name.toLowerCase()}_${suffix}`;
  const email = `${username}@example.invalid`;
  const registered = await request('/auth/register', {
    method: 'POST', status: 201, data: { email, name, password, username },
  });
  const session = await request('/auth/login', { method: 'POST', data: { email, password } });
  assert.equal(session.user.id, registered.user.id);
  return session;
}

function nextEvent(socket, event, predicate = () => true) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off(event, receive);
      reject(new Error(`Missing socket event ${event}`));
    }, 4000);
    function receive(value) {
      if (!predicate(value)) return;
      clearTimeout(timeout);
      socket.off(event, receive);
      resolve(value);
    }
    socket.on(event, receive);
  });
}

function openSocket(t, token) {
  const socket = io(server.origin, { auth: { token }, autoConnect: false, forceNew: true, reconnection: false });
  t.after(() => socket.disconnect());
  return socket;
}

test('two-account chat, connection requests and appointments', async (t) => {
  assert.equal((await request('/health')).status, 'ok');
  const preflight = await fetch(new URL('/api/messages', server), {
    method: 'OPTIONS',
    headers: {
      Origin: 'http://localhost:5418',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization,content-type',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost:5418');

  const [alice, bob, other] = await Promise.all([register('Alice'), register('Bob'), register('Other')]);
  const aliceSocket = openSocket(t, alice.token);
  const bobSocket = openSocket(t, bob.token);
  const bobSecondSocket = openSocket(t, bob.token);
  const unauthorized = openSocket(t);
  const denied = nextEvent(unauthorized, 'connect_error');
  unauthorized.connect();
  assert.match((await denied).message, /Unauthorized/);
  await Promise.all([aliceSocket, bobSocket, bobSecondSocket].map(socket => {
    const connected = nextEvent(socket, 'connect');
    socket.connect();
    return connected;
  }));

  const found = await request(`/users/search?q=${bob.user.username}`, { token: alice.token });
  assert.equal(found[0]._id, bob.user.id);
  const bio = 'MeetSync local integration test';
  await request('/users/profile', { method: 'PUT', token: bob.token, data: { bio } });
  assert.equal((await request(`/users/${bob.user.username}`)).bio, bio);

  const [friendRequest, notified] = await Promise.all([
    request('/requests/send', { method: 'POST', token: alice.token, status: 201, data: { to_user: bob.user.id } }),
    nextEvent(bobSocket, 'new_request'),
  ]);
  assert.equal(notified._id, friendRequest._id);
  const incoming = await request('/requests/incoming', { token: bob.token });
  assert.equal(incoming[0]._id, friendRequest._id);
  const [accepted, acceptanceEvent] = await Promise.all([
    request(`/requests/${friendRequest._id}/accept`, { method: 'PUT', token: bob.token }),
    nextEvent(aliceSocket, 'request_accepted'),
  ]);
  const room = accepted.conversationId;
  assert.equal(acceptanceEvent.conversation._id, room);
  assert.equal((await request('/conversations', { token: bob.token }))[0]._id, room);
  await request(`/messages/${room}`, { token: other.token, status: 403 });

  const send = (token, data) => request('/messages', {
    method: 'POST', token, status: [200, 201], data: { conversation_id: room, ...data },
  });
  const history = () => request(`/messages/${room}`, { token: bob.token });
  const text = { message_text: 'Retry this text', client_message_id: randomUUID() };
  const deliveries = [];
  bobSocket.on('receiveMessage', message => deliveries.push(message));
  const started = performance.now();
  const live = nextEvent(bobSocket, 'receiveMessage').then(value => {
    t.diagnostic(`First online delivery took ${Math.round(performance.now() - started)} ms on loopback`);
    return value;
  });
  const alsoLive = nextEvent(bobSecondSocket, 'receiveMessage');
  const [first, retry, delivered, deliveredToSecondTab] = await Promise.all([
    send(alice.token, text), send(alice.token, text), live, alsoLive,
  ]);
  assert.equal(first._id, retry._id);
  assert.equal(first._id, delivered._id);
  assert.equal(first._id, deliveredToSecondTab._id);
  const sameText = await send(alice.token, { ...text, client_message_id: randomUUID() });
  assert.notEqual(first._id, sameText._id);
  assert.equal((await history()).filter(message => message.message_text === text.message_text).length, 2);

  const imageMessage = { message_type: 'image', image_url: image, client_message_id: randomUUID() };
  const [photo, imageEvent] = await Promise.all([send(bob.token, imageMessage), nextEvent(aliceSocket, 'receiveMessage', message => message.message_type === 'image')]);
  assert.equal(imageEvent.image_url, image);
  assert.equal((await send(bob.token, imageMessage))._id, photo._id);
  assert.equal(deliveries.filter(message => message._id === first._id).length, 1);

  const burst = Array.from({ length: 20 }, (_, index) => ({
    message_text: `Burst message ${index + 1}`,
    client_message_id: randomUUID(),
  }));
  const burstIds = new Set(burst.map(message => message.client_message_id));
  const deliveredBurst = new Map();
  const liveBurst = nextEvent(bobSocket, 'receiveMessage', message => {
    if (burstIds.has(message.client_message_id)) deliveredBurst.set(message.client_message_id, message._id);
    return deliveredBurst.size === burst.length;
  });
  const [sentBurst] = await Promise.all([
    Promise.all(burst.map(item => send(alice.token, item))),
    liveBurst,
  ]);
  assert.deepEqual(burst.map(message => deliveredBurst.get(message.client_message_id)), sentBurst.map(message => message._id));
  const storedBurst = (await history()).filter(message => message.message_text.startsWith('Burst message '));
  assert.equal(storedBurst.length, burst.length);
  assert.equal(deliveries.filter(message => message.message_text.startsWith('Burst message ')).length, burst.length);

  bobSocket.disconnect();
  const offline = await send(alice.token, { message_text: 'Sent while Bob was offline', client_message_id: randomUUID() });
  const reconnected = nextEvent(bobSocket, 'connect');
  bobSocket.connect();
  await reconnected;
  assert.equal((await history()).filter(message => message._id === offline._id).length, 1);

  const scheduledFor = new Date(Date.now() + 3 * 86400000).toISOString();
  const createAppointment = () => request('/appointments', {
    method: 'POST', token: alice.token, status: 201,
    data: { conversationId: room, scheduledFor, title: 'Integration appointment', duration: '45 minutes', note: 'Test note' },
  });
  const newCard = nextEvent(bobSocket, 'receiveMessage', message => message.message_type === 'appointment');
  const appointment = await createAppointment();
  const card = await newCard;
  assert.equal(card._id, appointment.message._id);
  assert.equal(card.appointment_id.title, 'Integration appointment');
  assert.equal(card.appointment_id.duration, '45 minutes');
  assert.equal(card.appointment_id.scheduled_for, scheduledFor);
  assert.equal((await history()).filter(message => message._id === appointment.message._id).length, 1);
  const acceptEvent = nextEvent(aliceSocket, 'appointmentUpdated');
  await request(`/appointments/${appointment._id}/accept`, { method: 'PUT', token: bob.token });
  assert.equal((await acceptEvent).status, 'accepted');
  const reject = await createAppointment();
  await request(`/appointments/${reject._id}/reject`, { method: 'PUT', token: bob.token });
  const cancel = await createAppointment();
  await request(`/appointments/${cancel._id}`, { method: 'DELETE', token: alice.token });
  const appointments = await request('/appointments', { token: bob.token });
  assert.deepEqual(appointments.map(item => item.status).sort(), ['accepted', 'cancelled', 'rejected']);
});
