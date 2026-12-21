// Port of jsx-a11y/href-no-hash from eslint-plugin-jsx-a11y 5.1.1 (MIT,
// Ethan Cohen), the version eslint-config-react-app 2.1.0 used. jsx-a11y 6
// removed the rule; its replacement (anchor-is-valid) reports more cases.
import jsxAstUtils from 'jsx-ast-utils';

const { getProp, getPropValue, elementType } = jsxAstUtils;

export default {
  meta: {
    type: 'problem',
    schema: [{
      type: 'object',
      properties: {
        components: { type: 'array', items: { type: 'string' }, uniqueItems: true },
        specialLink: { type: 'array', items: { type: 'string' }, uniqueItems: true }
      },
      additionalProperties: false
    }]
  },
  create: context => ({
    JSXOpeningElement: node => {
      const options = context.options[0] || {};
      const typesToValidate = ['a'].concat(options.components || []);
      if (typesToValidate.indexOf(elementType(node)) === -1) {
        return;
      }
      const propsToValidate = ['href'].concat(options.specialLink || []);
      propsToValidate
        .map(prop => getPropValue(getProp(node.attributes, prop)))
        .forEach(value => {
          if (value === '#') {
            context.report({
              node,
              message: 'Links must not point to "#". Use a more descriptive href or use a button instead.'
            });
          }
        });
    }
  })
};
