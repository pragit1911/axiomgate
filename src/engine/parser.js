const MAX_EXPRESSION_LENGTH = 2048;
const MAX_TOKENS = 512;
const MAX_PARSE_DEPTH = 64;
const MAX_CARDINALITY_SYMBOLS = 64;
const MAX_CARDINALITY_CELLS = 1024;
const MAX_NUMERIC_MAGNITUDE = 1e12;
const STRICT_INEQUALITY_EPSILON = 1e-6;
const ZERO_NODE = '__ZERO__';

const FORBIDDEN_IDENTIFIERS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
  ZERO_NODE,
]);

const KEYWORD_TOKENS = Object.freeze({
  NOT: 'NOT',
  AND: 'AND',
  OR: 'OR',
  XOR: 'XOR',
  IMPLIES: 'IMPLIES',
  IFF: 'IFF',
  TRUE: 'TRUE',
  FALSE: 'FALSE',
});

function isIdentStart(ch) {
  return /[A-Za-z0-9_.:]/.test(ch);
}

function isIdentContinue(ch) {
  return /[A-Za-z0-9_.:-]/.test(ch);
}

export function assertSafeIdentifier(name, contextLabel = 'identifier') {
  if (typeof name !== 'string' || name.length === 0) {
    throw new Error(`Empty ${contextLabel} is not allowed.`);
  }
  if (name.length > 128) {
    throw new Error(`${contextLabel} "${name.slice(0, 24)}..." exceeds 128-character limit.`);
  }
  if (FORBIDDEN_IDENTIFIERS.has(name)) {
    throw new Error(`Reserved identifier "${name}" is not permitted as a ${contextLabel}.`);
  }
  if (name.endsWith('-')) {
    throw new Error(`${contextLabel} "${name}" cannot end with a hyphen.`);
  }
}

function normalizeExpression(rawExpression) {
  if (typeof rawExpression !== 'string') {
    throw new Error('Constraint expression must be a string.');
  }
  const trimmed = rawExpression.trim();
  if (trimmed.length === 0) {
    throw new Error('Constraint expression cannot be empty.');
  }
  if (trimmed.length > MAX_EXPRESSION_LENGTH) {
    throw new Error(`Constraint expression exceeds maximum length of ${MAX_EXPRESSION_LENGTH} characters.`);
  }
  return trimmed;
}

function tokenizeBool(input) {
  const tokens = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (tokens.length >= MAX_TOKENS) {
      throw new Error(`Boolean expression exceeds maximum limit of ${MAX_TOKENS} tokens.`);
    }

    if (ch === '(') {
      tokens.push({ type: 'LPAREN', value: '(', pos: i });
      i++;
      continue;
    }

    if (ch === ')') {
      tokens.push({ type: 'RPAREN', value: ')', pos: i });
      i++;
      continue;
    }

    if (ch === '!' || ch === '~') {
      tokens.push({ type: 'NOT', value: ch, pos: i });
      i++;
      continue;
    }

    if (ch === '&') {
      const len = input[i + 1] === '&' ? 2 : 1;
      tokens.push({ type: 'AND', value: input.slice(i, i + len), pos: i });
      i += len;
      continue;
    }

    if (ch === '|') {
      const len = input[i + 1] === '|' ? 2 : 1;
      tokens.push({ type: 'OR', value: input.slice(i, i + len), pos: i });
      i += len;
      continue;
    }

    if (ch === '^') {
      tokens.push({ type: 'XOR', value: '^', pos: i });
      i++;
      continue;
    }

    if (input.startsWith('<=>', i) || input.startsWith('<->', i)) {
      tokens.push({ type: 'IFF', value: input.slice(i, i + 3), pos: i });
      i += 3;
      continue;
    }

    if (input.startsWith('=>', i) || input.startsWith('->', i)) {
      tokens.push({ type: 'IMPLIES', value: input.slice(i, i + 2), pos: i });
      i += 2;
      continue;
    }

    if (isIdentStart(ch)) {
      const start = i;
      while (i < input.length && isIdentContinue(input[i])) {
        if (input.startsWith('->', i)) break;
        i++;
      }
      const word = input.slice(start, i);
      const keyword = Object.prototype.hasOwnProperty.call(KEYWORD_TOKENS, word.toUpperCase())
        ? KEYWORD_TOKENS[word.toUpperCase()]
        : null;

      if (keyword) {
        tokens.push({ type: keyword, value: word, pos: start });
      } else {
        assertSafeIdentifier(word, 'Boolean symbol');
        tokens.push({ type: 'IDENT', value: word, pos: start });
      }
      continue;
    }

    throw new Error(`Unexpected character "${ch}" at position ${i}.`);
  }

  tokens.push({ type: 'EOF', value: '', pos: input.length });
  return tokens;
}

class BoolParser {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
    this.depth = 0;
  }

  peek() {
    return this.tokens[this.pos];
  }

  consume(expectedType) {
    const tok = this.tokens[this.pos];
    if (expectedType && tok.type !== expectedType) {
      const found = tok.type === 'EOF' ? 'end of expression' : `${tok.type} ("${tok.value}")`;
      throw new Error(`Expected ${expectedType} at position ${tok.pos}, but found ${found}.`);
    }
    this.pos++;
    return tok;
  }

  enterDepth() {
    this.depth++;
    if (this.depth > MAX_PARSE_DEPTH) {
      throw new Error(`Expression nesting exceeds maximum depth of ${MAX_PARSE_DEPTH}.`);
    }
  }

  leaveDepth() {
    this.depth--;
  }

  parse() {
    const node = this.parseIff();
    const trailing = this.peek();
    if (trailing.type !== 'EOF') {
      throw new Error(`Unexpected trailing token "${trailing.value}" at position ${trailing.pos}.`);
    }
    return node;
  }

  parseIff() {
    let left = this.parseImplies();
    while (this.peek().type === 'IFF') {
      this.consume('IFF');
      const right = this.parseImplies();
      left = { type: 'IFF', left, right };
    }
    return left;
  }

  parseImplies() {
    const left = this.parseOr();
    if (this.peek().type === 'IMPLIES') {
      this.consume('IMPLIES');
      this.enterDepth();
      const right = this.parseImplies();
      this.leaveDepth();
      return { type: 'IMPLIES', left, right };
    }
    return left;
  }

  parseOr() {
    let left = this.parseXor();
    while (this.peek().type === 'OR') {
      this.consume('OR');
      const right = this.parseXor();
      left = { type: 'OR', left, right };
    }
    return left;
  }

  parseXor() {
    let left = this.parseAnd();
    while (this.peek().type === 'XOR') {
      this.consume('XOR');
      const right = this.parseAnd();
      left = { type: 'XOR', left, right };
    }
    return left;
  }

  parseAnd() {
    let left = this.parseUnary();
    while (this.peek().type === 'AND') {
      this.consume('AND');
      const right = this.parseUnary();
      left = { type: 'AND', left, right };
    }
    return left;
  }

  parseUnary() {
    const tok = this.peek();
    if (tok.type === 'NOT') {
      this.consume('NOT');
      this.enterDepth();
      const operand = this.parseUnary();
      this.leaveDepth();
      return { type: 'NOT', operand };
    }
    if (tok.type === 'LPAREN') {
      this.consume('LPAREN');
      this.enterDepth();
      const inner = this.parseIff();
      this.leaveDepth();
      this.consume('RPAREN');
      return inner;
    }
    if (tok.type === 'TRUE') {
      this.consume('TRUE');
      return { type: 'CONST', value: true };
    }
    if (tok.type === 'FALSE') {
      this.consume('FALSE');
      return { type: 'CONST', value: false };
    }
    const ident = this.consume('IDENT');
    return { type: 'VAR', name: ident.value };
  }
}

function sameVar(a, b) {
  return a.type === 'VAR' && b.type === 'VAR' && a.name === b.name;
}

function isComplementVar(a, b) {
  return (
    (a.type === 'NOT' && sameVar(a.operand, b)) ||
    (b.type === 'NOT' && sameVar(b.operand, a))
  );
}

function simplifyAst(node) {
  switch (node.type) {
    case 'CONST':
    case 'VAR':
      return node;

    case 'NOT': {
      const op = simplifyAst(node.operand);
      if (op.type === 'CONST') return { type: 'CONST', value: !op.value };
      if (op.type === 'NOT') return op.operand;
      return { type: 'NOT', operand: op };
    }

    case 'AND': {
      const l = simplifyAst(node.left);
      const r = simplifyAst(node.right);
      if (l.type === 'CONST') return l.value ? r : { type: 'CONST', value: false };
      if (r.type === 'CONST') return r.value ? l : { type: 'CONST', value: false };
      if (sameVar(l, r)) return l;
      if (isComplementVar(l, r)) return { type: 'CONST', value: false };
      return { type: 'AND', left: l, right: r };
    }

    case 'OR': {
      const l = simplifyAst(node.left);
      const r = simplifyAst(node.right);
      if (l.type === 'CONST') return l.value ? { type: 'CONST', value: true } : r;
      if (r.type === 'CONST') return r.value ? { type: 'CONST', value: true } : l;
      if (sameVar(l, r)) return l;
      if (isComplementVar(l, r)) return { type: 'CONST', value: true };
      return { type: 'OR', left: l, right: r };
    }

    case 'IMPLIES': {
      const l = simplifyAst(node.left);
      const r = simplifyAst(node.right);
      if (l.type === 'CONST') return l.value ? r : { type: 'CONST', value: true };
      if (r.type === 'CONST') {
        return r.value ? { type: 'CONST', value: true } : simplifyAst({ type: 'NOT', operand: l });
      }
      if (sameVar(l, r)) return { type: 'CONST', value: true };
      return { type: 'IMPLIES', left: l, right: r };
    }

    case 'IFF': {
      const l = simplifyAst(node.left);
      const r = simplifyAst(node.right);
      if (l.type === 'CONST') return l.value ? r : simplifyAst({ type: 'NOT', operand: r });
      if (r.type === 'CONST') return r.value ? l : simplifyAst({ type: 'NOT', operand: l });
      if (sameVar(l, r)) return { type: 'CONST', value: true };
      if (isComplementVar(l, r)) return { type: 'CONST', value: false };
      return { type: 'IFF', left: l, right: r };
    }

    case 'XOR': {
      const l = simplifyAst(node.left);
      const r = simplifyAst(node.right);
      if (l.type === 'CONST') return l.value ? simplifyAst({ type: 'NOT', operand: r }) : r;
      if (r.type === 'CONST') return r.value ? simplifyAst({ type: 'NOT', operand: l }) : l;
      if (sameVar(l, r)) return { type: 'CONST', value: false };
      if (isComplementVar(l, r)) return { type: 'CONST', value: true };
      return { type: 'XOR', left: l, right: r };
    }

    default:
      throw new Error(`Unsupported AST node type "${node.type}".`);
  }
}

export class SymbolTable {
  constructor() {
    this.nameToId = new Map();
    this.idToName = new Map();
    this.nextId = 1;
  }

  getOrCreate(name) {
    assertSafeIdentifier(name, 'symbol');
    const existing = this.nameToId.get(name);
    if (existing !== undefined) return existing;
    const id = this.nextId++;
    this.nameToId.set(name, id);
    this.idToName.set(id, name);
    return id;
  }

  createAux() {
    return this.nextId++;
  }

  getVarCount() {
    return this.nextId - 1;
  }

  getName(id) {
    return this.idToName.get(id) ?? null;
  }

  getNamedEntries() {
    return Array.from(this.nameToId.entries());
  }
}

function tseitinEncode(ast, symbols, outClauses, memo) {
  switch (ast.type) {
    case 'VAR':
      return symbols.getOrCreate(ast.name);

    case 'NOT':
      return -tseitinEncode(ast.operand, symbols, outClauses, memo);

    case 'AND': {
      const l = tseitinEncode(ast.left, symbols, outClauses, memo);
      const r = tseitinEncode(ast.right, symbols, outClauses, memo);
      if (l === r) return l;
      const key = l < r ? `AND:${l}:${r}` : `AND:${r}:${l}`;
      const cached = memo.get(key);
      if (cached !== undefined) return cached;
      const aux = symbols.createAux();
      outClauses.push([-aux, l], [-aux, r], [-l, -r, aux]);
      memo.set(key, aux);
      return aux;
    }

    case 'OR': {
      const l = tseitinEncode(ast.left, symbols, outClauses, memo);
      const r = tseitinEncode(ast.right, symbols, outClauses, memo);
      if (l === r) return l;
      const key = l < r ? `OR:${l}:${r}` : `OR:${r}:${l}`;
      const cached = memo.get(key);
      if (cached !== undefined) return cached;
      const aux = symbols.createAux();
      outClauses.push([-l, aux], [-r, aux], [-aux, l, r]);
      memo.set(key, aux);
      return aux;
    }

    case 'IMPLIES': {
      const l = tseitinEncode(ast.left, symbols, outClauses, memo);
      const r = tseitinEncode(ast.right, symbols, outClauses, memo);
      const key = `IMP:${l}:${r}`;
      const cached = memo.get(key);
      if (cached !== undefined) return cached;
      const aux = symbols.createAux();
      outClauses.push([l, aux], [-r, aux], [-aux, -l, r]);
      memo.set(key, aux);
      return aux;
    }

    case 'IFF': {
      const l = tseitinEncode(ast.left, symbols, outClauses, memo);
      const r = tseitinEncode(ast.right, symbols, outClauses, memo);
      const key = l < r ? `IFF:${l}:${r}` : `IFF:${r}:${l}`;
      const cached = memo.get(key);
      if (cached !== undefined) return cached;
      const aux = symbols.createAux();
      outClauses.push([-aux, -l, r], [-aux, l, -r], [aux, l, r], [aux, -l, -r]);
      memo.set(key, aux);
      return aux;
    }

    case 'XOR': {
      const l = tseitinEncode(ast.left, symbols, outClauses, memo);
      const r = tseitinEncode(ast.right, symbols, outClauses, memo);
      const key = l < r ? `XOR:${l}:${r}` : `XOR:${r}:${l}`;
      const cached = memo.get(key);
      if (cached !== undefined) return cached;
      const aux = symbols.createAux();
      outClauses.push([-aux, l, r], [-aux, -l, -r], [aux, -l, r], [aux, l, -r]);
      memo.set(key, aux);
      return aux;
    }

    default:
      throw new Error(`Cannot Tseitin-encode AST node "${ast.type}".`);
  }
}

function collectDisjuncts(ast, out) {
  if (ast.type === 'OR') {
    collectDisjuncts(ast.left, out);
    collectDisjuncts(ast.right, out);
  } else {
    out.push(ast);
  }
}

function emitAssertedAst(ast, symbols, outClauses, memo) {
  if (ast.type === 'CONST') {
    if (!ast.value) outClauses.push([]);
    return;
  }

  if (ast.type === 'AND') {
    emitAssertedAst(ast.left, symbols, outClauses, memo);
    emitAssertedAst(ast.right, symbols, outClauses, memo);
    return;
  }

  if (ast.type === 'OR') {
    const disjuncts = [];
    collectDisjuncts(ast, disjuncts);
    const clause = disjuncts.map((d) => tseitinEncode(d, symbols, outClauses, memo));
    outClauses.push(clause);
    return;
  }

  if (ast.type === 'IMPLIES') {
    const lhsConjuncts = [];
    const stack = [ast.left];
    while (stack.length > 0) {
      const curr = stack.pop();
      if (curr.type === 'AND') {
        stack.push(curr.right, curr.left);
      } else {
        lhsConjuncts.push(curr);
      }
    }
    const rhsDisjuncts = [];
    collectDisjuncts(ast.right, rhsDisjuncts);

    const negLhs = lhsConjuncts.map((c) => -tseitinEncode(c, symbols, outClauses, memo));
    const posRhs = rhsDisjuncts.map((d) => tseitinEncode(d, symbols, outClauses, memo));
    outClauses.push([...negLhs, ...posRhs]);
    return;
  }

  if (ast.type === 'IFF') {
    const l = tseitinEncode(ast.left, symbols, outClauses, memo);
    const r = tseitinEncode(ast.right, symbols, outClauses, memo);
    outClauses.push([-l, r], [l, -r]);
    return;
  }

  if (ast.type === 'XOR') {
    const l = tseitinEncode(ast.left, symbols, outClauses, memo);
    const r = tseitinEncode(ast.right, symbols, outClauses, memo);
    outClauses.push([l, r], [-l, -r]);
    return;
  }

  const rootLit = tseitinEncode(ast, symbols, outClauses, memo);
  outClauses.push([rootLit]);
}

function parseSymbolList(rawList, macroName, minCount) {
  const items = rawList
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (items.length < minCount) {
    throw new Error(`${macroName} requires at least ${minCount} symbols.`);
  }
  if (items.length > MAX_CARDINALITY_SYMBOLS) {
    throw new Error(`${macroName} exceeds maximum limit of ${MAX_CARDINALITY_SYMBOLS} symbols.`);
  }

  const seen = new Set();
  for (let i = 0; i < items.length; i++) {
    const name = items[i];
    if (!/^[A-Za-z0-9_.:][A-Za-z0-9_.:-]*$/.test(name)) {
      throw new Error(`Invalid symbol "${name}" inside ${macroName}.`);
    }
    assertSafeIdentifier(name, `${macroName} symbol`);
    if (Object.prototype.hasOwnProperty.call(KEYWORD_TOKENS, name.toUpperCase())) {
      throw new Error(`Reserved keyword "${name}" cannot be used as a symbol in ${macroName}.`);
    }
    if (seen.has(name)) {
      throw new Error(`Duplicate symbol "${name}" inside ${macroName}.`);
    }
    seen.add(name);
  }

  return items;
}

export function encodeAtMostK(literals, k, symbols, outClauses) {
  const n = literals.length;

  if (!Number.isInteger(k)) {
    throw new Error(`Cardinality bound k must be an integer, got "${k}".`);
  }

  if (k < 0) {
    outClauses.push([]);
    return;
  }

  if (k === 0) {
    for (let i = 0; i < n; i++) {
      outClauses.push([-literals[i]]);
    }
    return;
  }

  if (k >= n) {
    return;
  }

  if (k === 1 && n <= 4) {
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        outClauses.push([-literals[i], -literals[j]]);
      }
    }
    return;
  }

  if ((n - 1) * k > MAX_CARDINALITY_CELLS) {
    throw new Error(
      `Cardinality constraint size (${n} symbols, k=${k}) exceeds safety bound of ${MAX_CARDINALITY_CELLS} counter cells.`
    );
  }

  const s = Array.from({ length: n - 1 }, () =>
    Array.from({ length: k }, () => symbols.createAux())
  );

  outClauses.push([-literals[0], s[0][0]]);
  for (let j = 1; j < k; j++) {
    outClauses.push([-s[0][j]]);
  }

  for (let i = 1; i < n - 1; i++) {
    outClauses.push([-literals[i], s[i][0]]);
    outClauses.push([-s[i - 1][0], s[i][0]]);
    for (let j = 1; j < k; j++) {
      outClauses.push([-literals[i], -s[i - 1][j - 1], s[i][j]]);
      outClauses.push([-s[i - 1][j], s[i][j]]);
    }
    outClauses.push([-literals[i], -s[i - 1][k - 1]]);
  }

  outClauses.push([-literals[n - 1], -s[n - 2][k - 1]]);
}

export function classifyConstraint(rawExpression) {
  const trimmed = normalizeExpression(rawExpression);
  if (/^DIFF\s*\(/i.test(trimmed)) return 'DIFFERENCE';
  if (/^BUDGET\s*\(/i.test(trimmed)) return 'BUDGET_CAP';
  if (/^ALLOC\s*\(/i.test(trimmed)) return 'BUDGET_ALLOC';
  return 'BOOLEAN';
}

export function compileBooleanRule(rule, symbols) {
  const trimmed = normalizeExpression(rule?.expression);
  const clauses = [];

  const mutexMatch = trimmed.match(/^MUTEX\s*\(([^()]+)\)$/i);
  if (mutexMatch) {
    const names = parseSymbolList(mutexMatch[1], 'MUTEX', 2);
    const ids = names.map((name) => symbols.getOrCreate(name));
    encodeAtMostK(ids, 1, symbols, clauses);
    return { ruleId: rule.id, sourceKey: rule.sourceKey, expression: trimmed, clauses };
  }

  const exactOneMatch = trimmed.match(/^EXACTLY_ONE\s*\(([^()]+)\)$/i);
  if (exactOneMatch) {
    const names = parseSymbolList(exactOneMatch[1], 'EXACTLY_ONE', 2);
    const ids = names.map((name) => symbols.getOrCreate(name));
    clauses.push([...ids]);
    encodeAtMostK(ids, 1, symbols, clauses);
    return { ruleId: rule.id, sourceKey: rule.sourceKey, expression: trimmed, clauses };
  }

  const atMostMatch = trimmed.match(/^AT_MOST_K\s*\(\s*(-?\d+)\s*,\s*([^()]+)\)$/i);
  if (atMostMatch) {
    const k = Number.parseInt(atMostMatch[1], 10);
    const names = parseSymbolList(atMostMatch[2], 'AT_MOST_K', 1);
    const ids = names.map((name) => symbols.getOrCreate(name));
    encodeAtMostK(ids, k, symbols, clauses);
    return { ruleId: rule.id, sourceKey: rule.sourceKey, expression: trimmed, clauses };
  }

  const atLeastMatch = trimmed.match(/^AT_LEAST_K\s*\(\s*(-?\d+)\s*,\s*([^()]+)\)$/i);
  if (atLeastMatch) {
    const k = Number.parseInt(atLeastMatch[1], 10);
    const names = parseSymbolList(atLeastMatch[2], 'AT_LEAST_K', 1);
    const ids = names.map((name) => symbols.getOrCreate(name));
    const negated = ids.map((id) => -id);
    encodeAtMostK(negated, ids.length - k, symbols, clauses);
    return { ruleId: rule.id, sourceKey: rule.sourceKey, expression: trimmed, clauses };
  }

  const body = trimmed.replace(/^REQUIRE\s+/i, '');
  const tokens = tokenizeBool(body);
  const ast = simplifyAst(new BoolParser(tokens).parse());
  const memo = new Map();
  emitAssertedAst(ast, symbols, clauses, memo);

  return { ruleId: rule.id, sourceKey: rule.sourceKey, expression: trimmed, clauses };
}

function parseBoundedNumber(rawNum, contextExpr) {
  const val = Number(rawNum);
  if (!Number.isFinite(val) || Math.abs(val) > MAX_NUMERIC_MAGNITUDE) {
    throw new Error(`Numeric value "${rawNum}" out of safe bounds in "${contextExpr}".`);
  }
  return val;
}

function buildDifferenceEdges(rule, expression, lhs, rhs, op, rawNum) {
  const val = parseBoundedNumber(rawNum, expression);
  const base = {
    ruleId: rule.id,
    sourceKey: rule.sourceKey,
    expression,
  };

  if (op === '<=') {
    return [{ ...base, lhs, rhs, bound: val, strict: false }];
  }
  if (op === '<') {
    return [{ ...base, lhs, rhs, bound: val - STRICT_INEQUALITY_EPSILON, strict: true }];
  }
  if (op === '>=') {
    return [{ ...base, lhs: rhs, rhs: lhs, bound: -val, strict: false }];
  }
  if (op === '>') {
    return [{ ...base, lhs: rhs, rhs: lhs, bound: -val - STRICT_INEQUALITY_EPSILON, strict: true }];
  }
  return [
    { ...base, lhs, rhs, bound: val, strict: false },
    { ...base, lhs: rhs, rhs: lhs, bound: -val, strict: false },
  ];
}

export function parseDifferenceRule(rule) {
  const trimmed = normalizeExpression(rule?.expression);
  const match = trimmed.match(/^DIFF\s*\(([^()]+)\)$/i);
  if (!match) {
    throw new Error(`Invalid DIFF expression: "${trimmed}". Expected DIFF(a - b <= 5) or DIFF(a <= 5).`);
  }

  const inner = match[1].trim();

  const pairMatch = inner.match(
    /^([A-Za-z_][A-Za-z0-9_.:]*)\s*-\s*([A-Za-z_][A-Za-z0-9_.:]*)\s*(<=|>=|<|>|==|=)\s*(-?\d+(?:\.\d+)?)$/
  );
  if (pairMatch) {
    const [, lhs, rhs, op, rawNum] = pairMatch;
    assertSafeIdentifier(lhs, 'DIFF variable');
    assertSafeIdentifier(rhs, 'DIFF variable');
    return buildDifferenceEdges(rule, trimmed, lhs, rhs, op, rawNum);
  }

  const singleMatch = inner.match(
    /^([A-Za-z_][A-Za-z0-9_.:]*)\s*(<=|>=|<|>|==|=)\s*(-?\d+(?:\.\d+)?)$/
  );
  if (singleMatch) {
    const [, variable, op, rawNum] = singleMatch;
    assertSafeIdentifier(variable, 'DIFF variable');
    return buildDifferenceEdges(rule, trimmed, variable, ZERO_NODE, op, rawNum);
  }

  throw new Error(
    `Unrecognized DIFF syntax: "${trimmed}". Use variable names without hyphens, e.g., DIFF(t_egress - t_dpi <= 5).`
  );
}

export function parseBudgetCap(rule) {
  const trimmed = normalizeExpression(rule?.expression);
  const match = trimmed.match(
    /^BUDGET\s*\(\s*([A-Za-z_][A-Za-z0-9_.:-]*)\s*<=\s*(\d+(?:\.\d+)?)\s*\)$/i
  );
  if (!match) {
    throw new Error(`Invalid BUDGET syntax: "${trimmed}". Expected BUDGET(pool_name <= 15).`);
  }
  const pool = match[1];
  assertSafeIdentifier(pool, 'BUDGET pool');
  const limit = parseBoundedNumber(match[2], trimmed);
  if (limit < 0) {
    throw new Error(`Budget limit must be non-negative in "${trimmed}".`);
  }
  return {
    ruleId: rule.id,
    sourceKey: rule.sourceKey,
    expression: trimmed,
    pool,
    limit,
  };
}

export function parseBudgetAllocation(rule) {
  const trimmed = normalizeExpression(rule?.expression);
  const match = trimmed.match(
    /^ALLOC\s*\(\s*([A-Za-z_][A-Za-z0-9_.:-]*)\s*>=\s*(\d+(?:\.\d+)?)\s*\)$/i
  );
  if (!match) {
    throw new Error(`Invalid ALLOC syntax: "${trimmed}". Expected ALLOC(pool_name >= 6.5).`);
  }
  const pool = match[1];
  assertSafeIdentifier(pool, 'ALLOC pool');
  const minCost = parseBoundedNumber(match[2], trimmed);
  if (minCost < 0) {
    throw new Error(`Allocation floor must be non-negative in "${trimmed}".`);
  }
  return {
    ruleId: rule.id,
    sourceKey: rule.sourceKey,
    expression: trimmed,
    pool,
    minCost,
  };
}

export function validateRuleExpression(expression, sourceKey = 'CHECK') {
  const kind = classifyConstraint(expression);
  const probe = { id: '__validate__', sourceKey, expression: String(expression).trim(), kind };

  if (kind === 'BOOLEAN') {
    compileBooleanRule(probe, new SymbolTable());
  } else if (kind === 'DIFFERENCE') {
    parseDifferenceRule(probe);
  } else if (kind === 'BUDGET_CAP') {
    parseBudgetCap(probe);
  } else if (kind === 'BUDGET_ALLOC') {
    parseBudgetAllocation(probe);
  }

  return kind;
}