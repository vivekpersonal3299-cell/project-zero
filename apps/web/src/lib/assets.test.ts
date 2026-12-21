import { describe, expect, it } from 'vitest';
import { emptyAssetForm, formatBytes, formatFromFilename, outputTone, parseIssues, toAssetInput } from './assets';

const ok = (over = {}) => ({ ...emptyAssetForm(), filename: 'cut_v1.MP4', sizeMb: '48.5', url: 'https://drive.example.test/a', ...over });

describe('asset form → payload', () => {
  it('reads the format from the file name and converts MB to bytes', () => {
    const r = toAssetInput(ok());
    expect(r).toEqual({ input: { kind: 'draft', filename: 'cut_v1.MP4', format: 'mp4', size_bytes: 50855936, url: 'https://drive.example.test/a' } });
  });
  it('final files need an output and may carry size and duration', () => {
    expect(toAssetInput(ok({ kind: 'final' }))).toEqual({ error: 'Choose which required output this file is for.' });
    const r = toAssetInput(ok({ kind: 'final', outputId: 'o1', width: '1080', height: '1920', duration: '15' }));
    expect(r).toMatchObject({ input: { kind: 'final', output_id: 'o1', width: 1080, height: 1920, duration_sec: 15 } });
  });
  it('explains what is missing', () => {
    expect(toAssetInput(ok({ filename: ' ' }))).toEqual({ error: 'Enter the file name.' });
    expect(toAssetInput(ok({ filename: 'noext', format: '' }))).toEqual({ error: 'Enter the file format, for example mp4 or png.' });
    expect(toAssetInput(ok({ sizeMb: '0' }))).toEqual({ error: 'Enter the file size in MB.' });
    expect(toAssetInput(ok({ sizeMb: 'abc' }))).toEqual({ error: 'Enter the file size in MB.' });
    expect(toAssetInput(ok({ url: 'drive/a' }))).toEqual({ error: 'Paste a link to the file (starting with http or https).' });
    expect(toAssetInput(ok({ width: '-5' }))).toEqual({ error: 'Enter a valid width, or leave it empty.' });
  });
});

describe('small helpers', () => {
  it('formatFromFilename', () => {
    expect(formatFromFilename('Banner_v2.PNG')).toBe('png');
    expect(formatFromFilename('archive')).toBe('');
  });
  it('parseIssues drops blanks and bullet marks', () => {
    expect(parseIssues('- Fix the end card\n\n2) Audio too loud\n  \n* Logo too small')).toEqual(['Fix the end card', 'Audio too loud', 'Logo too small']);
  });
  it('outputTone and formatBytes', () => {
    expect(outputTone('missing')).toBe('bad');
    expect(outputTone('approved')).toBe('ok');
    expect(formatBytes(52_000_000)).toBe('49.6 MB');
    expect(formatBytes(2048)).toBe('2 KB');
  });
});
