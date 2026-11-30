/** Replace only our two slots in one pass; never evaluate source text as a template. */
export function renderPromptTemplate(template: string, source: string, previousSource: string): string {
  const hasReference = /{{\s*previous_source\s*}}/.test(template);
  const rendered = template.replace(/{{\s*(prompt|previous_source)\s*}}/g, (_match, key: string) =>
    key === 'prompt' ? source : previousSource,
  );
  return previousSource && !hasReference
    ? '# Previous source — reference only, do not translate or answer\n' + previousSource + '\n\n' + rendered
    : rendered;
}
