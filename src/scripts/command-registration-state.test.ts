import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  hashCommandPayload,
  commandOptionsMatch,
  isRegistrationCurrent,
  readRegistrationState,
  registrationStatePath,
  writeRegistrationState,
} from './command-registration-state';

const ping = { name: 'ping', description: 'Ping', options: [{ name: 'echo', type: 3, required: false }] };
const track = { name: 'track', description: 'Track a run', type: 1 };

describe('hashCommandPayload', () => {
  it('is stable for identical payloads', () => {
    expect(hashCommandPayload([ping, track], 'app:prod')).toBe(hashCommandPayload([ping, track], 'app:prod'));
  });

  it('ignores command order and object key order', () => {
    const reordered = { options: ping.options, description: 'Ping', name: 'ping' };
    expect(hashCommandPayload([track, reordered], 'app:prod')).toBe(hashCommandPayload([ping, track], 'app:prod'));
  });

  it('changes when a command is added, removed or edited', () => {
    const base = hashCommandPayload([ping, track], 'app:prod');
    expect(hashCommandPayload([ping], 'app:prod')).not.toBe(base);
    expect(hashCommandPayload([ping, track, { name: 'new', description: 'New' }], 'app:prod')).not.toBe(base);
    expect(hashCommandPayload([ping, { ...track, description: 'Track your run' }], 'app:prod')).not.toBe(base);
    expect(hashCommandPayload([{ ...ping, options: [{ ...ping.options[0], required: true }] }, track], 'app:prod')).not.toBe(base);
  });

  it('changes with the scope so another bot or mode always registers', () => {
    expect(hashCommandPayload([ping], 'app-1:prod')).not.toBe(hashCommandPayload([ping], 'app-2:prod'));
    expect(hashCommandPayload([ping], 'app-1:prod')).not.toBe(hashCommandPayload([ping], 'app-1:dev'));
  });

  it('hashes builders through toJSON and ignores undefined fields', () => {
    const builder = { toJSON: () => ({ name: 'ping', description: 'Ping', options: [{ name: 'echo', type: 3, required: false }] }) };
    expect(hashCommandPayload([builder], 's')).toBe(hashCommandPayload([{ ...ping, extra: undefined }], 's'));
  });
});

describe('registration state', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cmd-state-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('is not current when nothing was ever registered', async () => {
    expect(await isRegistrationCurrent(registrationStatePath('prod', dir), 'abc')).toBe(false);
  });

  it('is current only for the hash that was written', async () => {
    const path = registrationStatePath('prod', dir);
    await writeRegistrationState(path, 'abc', 3);

    expect(await isRegistrationCurrent(path, 'abc')).toBe(true);
    expect(await isRegistrationCurrent(path, 'different')).toBe(false);
    expect(await readRegistrationState(path)).toMatchObject({ hash: 'abc', commandCount: 3 });
  });

  it('keeps prod and dev state separate', async () => {
    await writeRegistrationState(registrationStatePath('prod', dir), 'prod-hash', 1);
    expect(await isRegistrationCurrent(registrationStatePath('dev', dir), 'prod-hash')).toBe(false);
  });

  it('treats a corrupt state file as not registered', async () => {
    const path = registrationStatePath('prod', dir);
    await writeRegistrationState(path, 'abc', 1);
    writeFileSync(path, '{ not json');

    expect(await isRegistrationCurrent(path, 'abc')).toBe(false);
  });

  it('writes readable json', async () => {
    const path = registrationStatePath('prod', dir);
    await writeRegistrationState(path, 'abc', 2);
    expect(JSON.parse(readFileSync(path, 'utf8')).hash).toBe('abc');
  });
});

 describe('commandOptionsMatch', () => {
  it('accepts actual provider omission of the top-level options list for an optionless command', () => {
    expect(commandOptionsMatch([], undefined)).toBe(true);
    expect(commandOptionsMatch(undefined, [])).toBe(true);
    expect(commandOptionsMatch([], [{name:'export',type:11}])).toBe(false);
    expect(commandOptionsMatch([{name:'export',type:11}], undefined)).toBe(false);
    expect(commandOptionsMatch([], {})).toBe(false);
    expect(commandOptionsMatch([], null)).toBe(false);
    expect(commandOptionsMatch(undefined, null)).toBe(false);
  });
  it('accepts Discord omission of empty options and object key reordering', () => {
    expect(commandOptionsMatch([{ name: 'export', type: 1, options: [] }], [{ type: 1, name: 'export' }])).toBe(true);
  });
  it('accepts provider defaults for direct create/share subcommands without losing nested option semantics', () => {
    const expected = [
      { type:1, name:'create', description:'Create a build collage', options:[{type:11,name:'export',description:'tool_export.json (omit to use your latest export)',required:false}] },
      { type:1, name:'share', description:'Share one of your saved build collages', options:[] },
    ]
    const provider = [
      {type:1,name:'create',name_localizations:null,description:'Create a build collage',description_localizations:null,options:[{type:11,name:'export',description:'tool_export.json (omit to use your latest export)',name_localizations:null,description_localizations:null}]},
      {type:1,name:'share',name_localizations:null,description:'Share one of your saved build collages',description_localizations:null},
    ]
    expect(commandOptionsMatch(expected, provider)).toBe(true)
    expect(commandOptionsMatch(expected, [{...provider[0], options:[]},provider[1]])).toBe(false)
    expect(commandOptionsMatch(expected, [provider[0],{...provider[1],options:[{type:3,name:'unexpected'}]}])).toBe(false)
  })
  it('accepts the actual Discord readback form for the four Build Studio options', () => {
    const expected = [
      { type: 11, name: 'export', description: 'Official tool_export.json', required: false },
      { type: 3, name: 'name', description: 'Build name', required: false, min_length: 1, max_length: 48 },
      { type: 3, name: 'style', description: 'Board cards', required: false, choices: [
        { name: 'Solid', value: 'solid' }, { name: 'Glass', value: 'glass' }, { name: 'Nebula glass', value: 'nebula-glass' },
      ] },
      { type: 3, name: 'background', description: 'Game background artwork', required: false, autocomplete: true },
    ];
    const actual = [
      { type: 11, name: 'export', name_localizations: null, description: 'Official tool_export.json', description_localizations: null },
      { type: 3, name: 'name', name_localizations: null, description: 'Build name', description_localizations: null, min_length: 1, max_length: 48 },
      { type: 3, name: 'style', name_localizations: null, description: 'Board cards', description_localizations: null, choices: [
        { name: 'Solid', name_localizations: null, value: 'solid' }, { name: 'Glass', name_localizations: null, value: 'glass' }, { name: 'Nebula glass', name_localizations: null, value: 'nebula-glass' },
      ] },
      { type: 3, name: 'background', name_localizations: null, description: 'Game background artwork', description_localizations: null, autocomplete: true },
    ];
    expect(commandOptionsMatch(expected, actual)).toBe(true);
    expect(commandOptionsMatch(actual, expected)).toBe(true);
    expect(commandOptionsMatch(expected, actual.map((option, i) => i === 0 ? { ...option, required: true } : option))).toBe(false);
    expect(commandOptionsMatch(expected, actual.map((option, i) => i === 1 ? { ...option, max_length: 49 } : option))).toBe(false);
    expect(commandOptionsMatch(expected, actual.map((option, i) => i === 3 ? { ...option, autocomplete: false } : option))).toBe(false);
    expect(commandOptionsMatch(expected, actual.map((option, i) => i === 2 ? { ...option, choices: [{ name: 'Glass', value: 'glass' }] } : option))).toBe(false);
    expect(commandOptionsMatch(expected, [...actual].reverse())).toBe(false);
    expect(commandOptionsMatch(expected, actual.map((option, i) => i === 0 ? { ...option, name_localizations: { fr: 'exporter' } } : option))).toBe(false);
    expect(commandOptionsMatch(expected, actual.map((option, i) => i === 1 ? { ...option, description_localizations: {} } : option))).toBe(true);
    expect(commandOptionsMatch([{ name: 'name', name_localizations: { fr: 'nom' } }], [{ name: 'name', name_localizations: { fr: 'nom' } }])).toBe(true);
    expect(commandOptionsMatch([{ name: 'name', name_localizations: { fr: 'nom' } }], [{ name: 'name', name_localizations: { fr: 'autre' } }])).toBe(false);
  });
  it('rejects missing, reordered or changed subcommands and options', () => {
    const options = [{ name: 'all', type: 1 }, { name: 'export', type: 1 }];
    expect(commandOptionsMatch(options, options.slice(0, 1))).toBe(false);
    expect(commandOptionsMatch(options, [...options].reverse())).toBe(false);
    expect(commandOptionsMatch(options, [{ name: 'all', type: 1 }, { name: 'export', type: 2 }])).toBe(false);
  });
 });
