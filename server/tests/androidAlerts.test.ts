import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';
import * as permissions from '../src/modules/auth/authorizationEngine.js';
import { User } from '../src/modules/auth/userModel.js';
import { DeviceSession } from '../src/modules/auth/deviceSessionModel.js';
import { createDeviceSession, revokeDevice, type TokenPair } from '../src/modules/auth/deviceService.js';
import { signAccessToken } from '../src/modules/auth/tokenService.js';
import { androidAlertOwner } from '../src/modules/notification/androidAlerts.js';
import { Notification } from '../src/modules/notification/notificationModel.js';
import { createTestReplicaSet } from './setupReplSet.js';

describe('Scoped Android notification polling', () => {
  const app = createApp();
  const userId = 'demo-alert-user';
  const list = '/api/v1/notifications';
  const count = list + '/android-count';
  let db: Awaited<ReturnType<typeof createTestReplicaSet>>;
  let session: TokenPair;

  beforeAll(async () => {
    db = await createTestReplicaSet('androidAlertTest');
    await mongoose.connect(db.getUri());
  });

  beforeEach(async () => {
    const user = await User.create({
      userId, username: userId, fullName: 'Demo Alert', role: 'patient', passwordHash: 'unused', status: 'active',
    });
    session = await createDeviceSession({
      user, deviceId: 'demo-phone', deviceName: 'Demo', userAgent: 'test', ip: '127.0.0.1',
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all([User.deleteMany({}), DeviceSession.deleteMany({}), Notification.deleteMany({})]);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await db.stop();
  });

  const get = (path: string, token: string) => request(app).get(path).set('Authorization', 'Bearer ' + token);
  const issue = async (token = session.accessToken) => {
    const response = await get(list + '?limit=1&androidAlerts=1', token).expect(200);
    expect(response.headers['cache-control']).toContain('no-store');
    return response.body.data.alertToken as string;
  };

  it('requires an explicit request and a real session owned by the signed-in user', async () => {
    expect((await get(list, session.accessToken).expect(200)).body.data).not.toHaveProperty('alertToken');
    const access = { userId, role: 'patient' as const, scopes: ['notification:read_own'] };
    expect(await issue(signAccessToken(access))).toBeUndefined();
    expect(await issue(signAccessToken({ ...access, deviceSessionId: 'missing' }))).toBeUndefined();
    const other = { ...access, userId: 'another-user', deviceSessionId: session.deviceSessionId };
    expect(await issue(signAccessToken(other))).toBeUndefined();
  });

  it('excludes sensitive fields, read messages and notifications belonging to other users', async () => {
    const token = await issue();
    const claims = jwt.decode(token) as jwt.JwtPayload;
    expect(Object.keys(claims).sort()).toEqual(['aud', 'deviceSessionId', 'exp', 'iat', 'type']);
    expect(claims.type).toBe('android-alerts');
    expect(claims.aud).toBe('aarogya-drishti:notifications:android-count');
    expect(claims.exp! - claims.iat!).toBe(86400);
    const item = { recipientId: userId, title: 'Demo only', body: 'Private demo message', metadata: { field: 'private' } };
    await Notification.create([
      { ...item, notificationId: 'first', createdAt: new Date(1000) },
      { ...item, notificationId: 'second', createdAt: new Date(2000) },
      { ...item, notificationId: 'already-read', createdAt: new Date(3000), read: true },
      { ...item, notificationId: 'other', createdAt: new Date(4000), recipientId: 'other' },
    ]);
    const response = await get(count + '?recipientId=other', token).expect(200);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.body.data).toEqual({ unreadCount: 2, latestId: 'second' });
    const foreground = await get(list + '?limit=1&androidAlerts=1', session.accessToken).expect(200);
    expect(foreground.body.data).toMatchObject(response.body.data);
    await Notification.updateMany({ recipientId: userId }, { $set: { read: true } });
    expect((await get(count, token).expect(200)).body.data).toEqual({ unreadCount: 0, latestId: '' });
  });

  it('rejects absent, invalid and general access credentials, and cannot read or edit the inbox with an alert token', async () => {
    const token = await issue();
    await request(app).get(count).expect(401);
    await get(count, 'invalid').expect(401);
    await get(count, session.accessToken).expect(401);
    await get(list, token).expect(401);
    await request(app).patch(list + '/read-all').set('Authorization', 'Bearer ' + token).expect(401);
  });

  it('stops working at 24 hours without changing the login lifetime', async () => {
    const token = await issue();
    expect(session.expiresInSec).toBe(900);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86400000);
    expect(await androidAlertOwner('Bearer ' + token)).toBeNull();
  });

  it('checks the current read capability on every poll', async () => {
    const token = await issue();
    const check = vi.spyOn(permissions, 'hasCapability').mockResolvedValue(false);
    await get(count, token).expect(401);
    expect(check).toHaveBeenCalledWith({ id: userId, role: 'patient' }, 'notification:read_own');
  });

  it('honors device revocation immediately', async () => {
    const token = await issue();
    await revokeDevice(userId, session.deviceSessionId);
    await get(count, token).expect(401);
  });

  it('rejects expired sessions and inactive users', async () => {
    const token = await issue();
    await User.updateOne({ userId }, { $set: { status: 'suspended' } });
    await get(count, token).expect(401);
    await User.updateOne({ userId }, { $set: { status: 'active' } });
    await DeviceSession.updateOne({ userId }, { $set: { expiresAt: new Date(0) } });
    await get(count, token).expect(401);
  });
});
