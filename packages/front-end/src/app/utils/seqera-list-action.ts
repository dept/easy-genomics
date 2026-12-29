import { Laboratory } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory';

export type SeqeraListAction = 'fetch' | 'refreshLab' | 'promptForToken' | 'skip';

/**
 * What the lab page does about its Seqera lists for a loaded lab. Token details can be missing
 * from a lab record; the page refreshes the lab once to get them, then gives up rather than loop.
 */
export function seqeraListAction(
  lab: Pick<Laboratory, 'NextFlowTowerEnabled' | 'HasNextFlowTowerAccessToken'>,
  hasRefreshedForTokenDetails: boolean,
): SeqeraListAction {
  if (!lab.NextFlowTowerEnabled) {
    return 'skip';
  }
  if (lab.HasNextFlowTowerAccessToken == null) {
    return hasRefreshedForTokenDetails ? 'skip' : 'refreshLab';
  }
  return lab.HasNextFlowTowerAccessToken ? 'fetch' : 'promptForToken';
}
