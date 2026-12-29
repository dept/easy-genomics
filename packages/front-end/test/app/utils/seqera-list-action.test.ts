import { seqeraListAction, SeqeraListAction } from '../../../src/app/utils/seqera-list-action';

type SeqeraLab = Parameters<typeof seqeraListAction>[0];

describe('seqeraListAction', () => {
  it.each<[SeqeraListAction, string, SeqeraLab, boolean]>([
    ['skip', 'a lab without Seqera', { NextFlowTowerEnabled: false, HasNextFlowTowerAccessToken: true }, false],
    ['refreshLab', 'unknown token details before a refresh', { NextFlowTowerEnabled: true }, false],
    ['skip', 'unknown token details after a refresh', { NextFlowTowerEnabled: true }, true],
    ['promptForToken', 'a missing token', { NextFlowTowerEnabled: true, HasNextFlowTowerAccessToken: false }, false],
    ['fetch', 'a lab with a token', { NextFlowTowerEnabled: true, HasNextFlowTowerAccessToken: true }, true],
  ])('returns %s for %s', (expected, _description, lab, hasRefreshedForTokenDetails) => {
    expect(seqeraListAction(lab, hasRefreshedForTokenDetails)).toBe(expected);
  });
});
