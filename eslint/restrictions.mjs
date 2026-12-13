const MAX_PARAMS = 5;

/** Constructors take as many dependencies as they need; `max-params` cannot leave them out, so these are selectors. */
export const tooManyParams = [
  'FunctionDeclaration',
  'ArrowFunctionExpression',
  ':not(MethodDefinition) > FunctionExpression',
  'TSDeclareFunction',
  'TSFunctionType',
  'TSMethodSignature',
  'MethodDefinition[kind!="constructor"] > FunctionExpression',
  'MethodDefinition[kind!="constructor"] > TSEmptyBodyFunctionExpression',
  'TSAbstractMethodDefinition[kind!="constructor"] > TSEmptyBodyFunctionExpression'
].map(node => ({
  selector: `${node}[params.length>${MAX_PARAMS}]`,
  message: `More than ${MAX_PARAMS} parameters: pass a single readonly params object.`
}));

export const numberCast = {
  selector: 'CallExpression[callee.name="Number"]',
  message: 'Cast with unary plus: +value.'
};

export const promiseConstructor = {
  selector: 'NewExpression[callee.name="Promise"]:has(MemberExpression[property.name="then"])',
  message: 'Use async/await instead of a Promise constructor around a promise.'
};

export const enumExpectation = {
  selector: 'CallExpression[callee.property.name=/^(toBe|toEqual|toStrictEqual)$/] > MemberExpression.arguments[object.name=/Enum$/]',
  message: 'Assert the literal, not the enum the code returns.'
};

const RUNNER_GLOBALS = 'describe|it|test|expect|jest|vi|beforeAll|beforeEach|afterAll|afterEach|fit|xit|xtest|fdescribe|xdescribe';

export const runnerGlobals = [
  `VariableDeclaration[declare=true] > VariableDeclarator[id.name=/^(${RUNNER_GLOBALS})$/]`,
  `TSDeclareFunction[declare=true][id.name=/^(${RUNNER_GLOBALS})$/]`
].map(selector => ({
  selector,
  message: 'Do not declare a global of the test runner: the lint rules stop recognizing its calls.'
}));
