import assert from 'node:assert/strict';
import test from 'node:test';
import { BridgeError } from '../src/bridge';
import { queryDeviceChoices, requireSelectable, reserveTouch } from '../src/device-reservation';
import { Transport } from '../src/protocol';

const token = '11111111-1111-4111-8111-111111111111';
const previous = '22222222-2222-4222-8222-222222222222';

function fixture(overrides: Record<string, unknown> = {}) {
  const calls: string[] = [];
  let terminal: ((e: Error) => void) | undefined;
  const bridge: Transport = {
    request: async (method, params) => {
      calls.push(method);
      if (['touchRelease','touchArm'].includes(method)) assert.deepEqual(params, {token});
      if (method === 'touchAcquire') assert.deepEqual(params, {deviceId:'phone'});
      const reply: Record<string, unknown> = {
        touchAcquire:{deviceId:'phone',token,previous}, touchArm:{armed:true}, touchRelease:{released:true},
        deviceStates:{devices:['available','busy','offline','recovery','unknown','touchRecovery'].map(status=>({id:status,status}))},
        devices:{devices:[{id:'legacy-phone'}]}, ...overrides,
      };
      const result = reply[method];
      if (result instanceof Error) throw result;
      return result;
    },
    dispose: async () => {},
    onTerminated: callback => { terminal = callback; return () => { terminal = undefined; }; },
  };
  return {bridge,calls,close:()=>terminal?.(new Error('end of pipe'))};
}

test('debug support is negotiated with device discovery without affecting ordinary runs', async () => {
  const legacy = fixture();
  await assert.rejects(queryDeviceChoices(legacy.bridge, true), /普通运行仍可使用/);
  assert.ok((await queryDeviceChoices(legacy.bridge)).length);
  const current = fixture({deviceStates:{flowDebugVersion:1, devices:[]}});
  assert.deepEqual(await queryDeviceChoices(current.bridge, true), []);
  assert.deepEqual(current.calls, ['deviceStates']);
});

test('read-only picker distinguishes offline, CI ownership, and recoverable touch', async () => {
  const {bridge,calls}=fixture();
  const items = await queryDeviceChoices(bridge);
  assert.deepEqual(calls,['deviceStates']);
  for (const item of items) {
    if (item.status==='available' || item.status==='touchRecovery') assert.equal(requireSelectable(item),item.label);
    else assert.throws(()=>requireSelectable(item));
  }
  assert.equal(requireSelectable(items[1],items[1].label),items[1].label);
  for(const devices of [[{id:'one'}],[{id:'one',status:'legacy'}],[{id:'one',status:'__proto__'}],
    [{id:'one',status:'busy'},{id:'one',status:'available'}]]) {
    await assert.rejects(queryDeviceChoices(fixture({deviceStates:{devices}}).bridge));
  }
});

test('old CLI permits normal editing but recording cannot silently skip the lock', async () => {
  const unsupported = new BridgeError('UNKNOWN_METHOD','unsupported');
  const {bridge,calls}=fixture({deviceStates:unsupported,touchAcquire:unsupported});
  const items = await queryDeviceChoices(bridge);
  assert.equal(requireSelectable(items[0]),'legacy-phone');
  await reserveTouch(bridge,'phone',false,async()=>{calls.push('legacy-verify')});
  await assert.rejects(reserveTouch(bridge,'phone',true,async()=>assert.fail()),/更新配套 CLI/);
  assert.deepEqual(calls,['deviceStates','devices','touchAcquire','legacy-verify','touchAcquire']);
  await assert.rejects(queryDeviceChoices(fixture({deviceStates:new BridgeError('DEVICE_ERROR','blocked')}).bridge),/blocked/);
});

test('only an armed recording starts HDC and release needs its own confirmation', async () => {
  const {bridge,calls,close}=fixture();
  const guard=await reserveTouch(bridge,'phone',true,async old=>{assert.equal(old,previous); calls.push('verify')},()=>assert.fail());
  assert.equal(guard!.token,token);
  assert.deepEqual(calls,['touchAcquire','verify','touchArm']);
  await guard!.release();close();
  assert.deepEqual(calls,['touchAcquire','verify','touchArm','touchRelease']);
  await assert.rejects(guard!.release());
  const check=fixture();
  await reserveTouch(check.bridge,'phone',false,async()=>{});
  assert.deepEqual(check.calls,['touchAcquire','touchRelease']);
});

test('failed verification, unknown owner and broken pipe never grant or fake release', async () => {
  for (const reply of [{deviceId:'other',token}, {deviceId:'phone',token:'bad'}, {deviceId:'phone',token,previous:'bad'},
    new BridgeError('DEVICE_BUSY','busy')]) {
    const f=fixture({touchAcquire:reply});
    await assert.rejects(reserveTouch(f.bridge,'phone',true,async()=>assert.fail()));
    assert.deepEqual(f.calls,['touchAcquire']);
  }
  const stopped = fixture();
  await assert.rejects(reserveTouch(stopped.bridge,'phone',true,async()=>stopped.close()),/end of pipe/);
  assert.deepEqual(stopped.calls,['touchAcquire']);
  const active = fixture();
  let lost=0;
  const guard=await reserveTouch(active.bridge,'phone',true,async()=>{},()=>lost++);
  active.close();assert.equal(lost,1);
  await assert.rejects(guard!.release(),/end of pipe/);
  guard!.abandon();
  assert.deepEqual(active.calls,['touchAcquire','touchArm']);
  const noProof=await reserveTouch(fixture({touchRelease:{released:false}}).bridge,'phone',true,async()=>{});
  await assert.rejects(noProof!.release(),/未确认/);
  noProof!.abandon();
});
