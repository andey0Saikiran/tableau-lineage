import type { DeadField } from './audit';

/**
 * How to describe a dead-weight list without claiming more than the audit
 * established. The connect card and the audit panel sit next to each other and
 * both use this, so they can never disagree.
 *
 * The list mixes calculations, columns and parameters, and grades each one by
 * confidence. So name what is actually in it, and hedge unless every entry is a
 * definite "unused". `incomplete` is set when a section of the workbook failed
 * to parse: SQL and filters are reachability roots, so a field used only there
 * would come back "unused" and nothing can be called definite.
 */
export function deadWording(
  dead: DeadField[],
  incomplete = false,
): { certainty: 'unused' | 'likely unused'; noun: [one: string, many: string]; hasParameters: boolean } {
  const params = dead.filter((d) => d.kind === 'parameter').length;
  const noun: [string, string] =
    params === 0 ? ['field', 'fields']
      : params === dead.length ? ['parameter', 'parameters']
        : ['field or parameter', 'fields and parameters'];
  const certainty =
    !incomplete && dead.every((d) => d.confidence === 'unused') ? 'unused' : 'likely unused';
  return { certainty, noun, hasParameters: params > 0 };
}
