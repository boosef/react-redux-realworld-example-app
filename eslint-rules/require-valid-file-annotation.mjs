// Port of flowtype/require-valid-file-annotation from eslint-plugin-flowtype
// 2.39.1 (BSD-3-Clause, Gajus Kuizinas), the version eslint-config-react-app
// 2.1.0 used. The maintained Flow plugins do not support ESLint 10. Only the
// rule's default behavior (no options) is kept, which is how CRA ran it.
const FLOW_MATCHER = /^@(?:no)?flow$/;

const looksLikeFlowFileAnnotation = comment => /@(?:no)?flo/i.test(comment);

const isFlowFileAnnotation = comment =>
  comment.split(/[ \t\r\n\\*/]+/).some(part => FLOW_MATCHER.test(part));

const pairs = str => {
  const out = [];
  for (let i = 0; i < str.length - 1; i++) {
    out.push(str[i] + str[i + 1]);
  }
  return out;
};

const fuzzyStringMatch = (needle, haystack, weight) => {
  if (needle.length === 0 || haystack.length === 0) {
    return false;
  }
  const pairs1 = pairs(needle);
  const pairs2 = pairs(haystack);
  let hitCount = 0;
  pairs1.forEach(p1 => pairs2.forEach(p2 => { if (p1 === p2) hitCount++; }));
  return hitCount > 0 && (2.0 * hitCount) / (pairs1.length + pairs2.length) >= weight;
};

const checkAnnotationSpelling = comment =>
  /@[a-z]+\b/.test(comment) && fuzzyStringMatch(comment.replace(/no/i, ''), '@flow', 0.20);

export default {
  meta: { type: 'problem', schema: [] },
  create: context => ({
    Program: () => {
      const sourceCode = context.sourceCode;
      const firstToken = sourceCode.ast.tokens[0];
      const annotation = sourceCode.getAllComments()
        .find(comment => looksLikeFlowFileAnnotation(comment.value));
      if (!annotation) {
        return;
      }
      if (firstToken && firstToken.range[0] < annotation.range[0]) {
        context.report({ loc: annotation.loc, message: 'Flow file annotation not at the top of the file.' });
      }
      const value = annotation.value.trim();
      if (isFlowFileAnnotation(value)) {
        return;
      }
      context.report({
        loc: annotation.loc,
        message: checkAnnotationSpelling(value)
          ? 'Misspelled or malformed Flow file annotation.'
          : 'Malformed Flow file annotation.'
      });
    }
  })
};
