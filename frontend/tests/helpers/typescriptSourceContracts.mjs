import ts from "typescript";


function scriptKindFor(fileName) {
  return /\.tsx$/i.test(fileName) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
}


export function parseTypeScriptSource(fileName, source) {
  const sourceFile = /** @type {import('typescript').SourceFile & { parseDiagnostics: readonly import('typescript').Diagnostic[] }} */ (ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(fileName),
  ));
  if (sourceFile.parseDiagnostics.length > 0) {
    const message = ts.flattenDiagnosticMessageText(
      sourceFile.parseDiagnostics[0].messageText,
      " ",
    );
    throw new Error(`cannot parse ${fileName}: ${message}`);
  }
  return sourceFile;
}


function namedFunctionNodes(sourceFile, functionName) {
  const matches = [];

  function visit(node) {
    if (
      ts.isFunctionDeclaration(node)
      && node.name?.text === functionName
    ) {
      matches.push(node);
    }

    if (
      ts.isVariableDeclaration(node)
      && ts.isIdentifier(node.name)
      && node.name.text === functionName
      && node.initializer
      && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    ) {
      matches.push(node);
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return matches;
}


export function findFunctionSource(sourceFile, functionName) {
  const matches = namedFunctionNodes(sourceFile, functionName);
  if (matches.length === 0) {
    throw new Error(`missing function: ${functionName}`);
  }
  if (matches.length > 1) {
    throw new Error(`duplicate function: ${functionName}`);
  }
  return matches[0].getText(sourceFile);
}
