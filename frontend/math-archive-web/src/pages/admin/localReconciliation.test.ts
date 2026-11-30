import { describe, expect, it } from 'vitest';
import { detectGrade, isServiceFile, mapLocalFile, resolveGrade, websiteOnly, type Grade, type Material, type Result } from './localReconciliation';

describe('local grade detection', () => {
  it.each([
    ['Навчальні матеріали/5 клас', 5], ['Навчальні матеріали/6 клас Математика', 6],
    ['7 клас/Алгебра', 7], ['Архів/8-й КЛАС/Геометрія', 8], ['Архів/КЛАС 9', 9],
    ['Архів/10 grade', 10], ['Архів/Grade 11', 11], ['05', 5], ['5', 5],
    ['  5 — клас Математика  ', 5], ['Архів/Загальні матеріали', null],
    ['Архів/Урок 5/2025', 'unknown'], ['Архів/Геометрія/05', 'unknown'], ['Архів/5 клас/6', 5],
    ['Архів/5 клас/6 клас', 'unknown'], ['Архів/5 клас 7 клас', 'unknown'],
    ['5 клас/Загальні матеріали', 'unknown'], ['Теми 5–11', 'unknown'], ['', 'unknown']
  ])('detects %s as %s', (folder, expected) => expect(detectGrade(folder)).toBe(expected));

  it.each(['общее', 'общие', 'загальне', 'загальні', 'загальні матеріали', 'general', 'common'])('recognizes general alias %s', alias =>
    expect(detectGrade('MathArchive files/  ' + alias.toUpperCase() + '  / nested')).toBeNull());

  it('excludes site verification files while keeping root images and ordinary HTML', () => {
    for (const [name, expected] of [['google0123456789abcdef.html', true], ['googleXXXXXXXX.html', true],
      ['googleclassroom.html', false], ['photo_123.jpg', false]] as const) {
      expect(isServiceFile(new File(['test'], name))).toBe(expected);
    }
  });

  it('applies folder corrections to all nested files and preserves parent exclusions', () => {
    expect(resolveGrade('Архів/Інше/Олімпіада', { 'Архів/Інше': 10 })).toBe(10);
    expect(resolveGrade('Архів/Інше/Олімпіада', { 'Архів/Інше': 10, 'Архів/Інше/Олімпіада': null })).toBeNull();
    expect(resolveGrade('Архів/Інше/Олімпіада', { 'Архів/Інше': 'exclude', 'Архів/Інше/Олімпіада': 10 })).toBe('exclude');
  });

  it('accepts supported files with relative paths and rejects unsupported or empty files', () => {
    const supported = new File(['test'], 'Геометрія.PDF');
    Object.defineProperty(supported, 'webkitRelativePath', { value: 'Матеріали/7 клас/Геометрія/Геометрія.PDF' });
    expect(mapLocalFile(supported, 0, 100)).toMatchObject({ folder: 'Матеріали/7 клас/Геометрія', supported: true });
    expect(mapLocalFile(new File([], 'empty.pdf'), 1, 100).supported).toBe(false);
    expect(mapLocalFile(new File(['test'], 'other.zip'), 2, 100).supported).toBe(false);
    expect(mapLocalFile(new File(['test'], 'trainer.html'), 3, 2).supported).toBe(false);
  });
});

describe('reverse reconciliation', () => {
  const material = (id: string, grade: Grade, hash: string | null, trainerGrades: number[] = []): Material =>
    ({ id, grade, hash, trainerGrades, fileName: id + '.pdf', title: id, size: 4, updatedAt: '', createdAt: '', topic: '' });

  it('matches globally, scopes the inventory, and counts a multi-grade material only once', () => {
    const materials = [material('same', 7, 'A'), material('other', 8, 'B'), material('new', 7, 'C'),
      material('unknown', 7, null), material('trainer', 5, 'D', [5, 7])];
    const local: Result[] = [{ id: 'renamed', grade: 'unknown', hash: 'A', status: 'matched', identical: [], sameName: [] }];
    expect(websiteOnly(materials, [], local)).toEqual([]);
    expect(websiteOnly(materials, [5, 7], local).map(row => [row.website?.id, row.status]))
      .toEqual([['new', 'websiteOnly'], ['unknown', 'review'], ['trainer', 'websiteOnly']]);
  });

  it('leaves a plausible updated version out of confirmed reverse misses', () => {
    const website = material('same-name', 7, 'B');
    const local: Result = { id: 'updated', grade: 7, hash: 'A', status: 'updated', identical: [], sameName: [website] };
    expect(websiteOnly([website], [7], [local])[0].status).toBe('review');
  });
});
