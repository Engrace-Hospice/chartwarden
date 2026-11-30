/**
 * Inline code (`python3 -c`, `node -e`, `perl -e`, a heredoc fed to an interpreter) that DECODES, READS or FETCHES text and then RUNS it
 * (CW-CM-02 hardening). The guard reads the text it is shown: `python3 -c "exec(base64.b64decode('…'))"` shows an encoded payload, and
 * `exec(open('/tmp/p.py').read())` shows a file it never opened, so what actually runs is invisible to every other rule. The same goes
 * for loading a module out of a scratch directory (`require('/tmp/p.js')`, `runpy.run_path('/tmp/p.py')`): the file is code the agent wrote
 * a moment ago, and the file rules judge only paths the command names as files to read or write.
 *
 * The rule is a conjunction, to keep everyday inline code allowed: a text-evaluating call whose argument is not a literal (`eval(x)`,
 * `exec(compile(src, …))`, `new Function(body)`, a `vm` runner) AND, anywhere in the same text (the text may be read on one line and evaluated
 * on the next), a decoder, a file read or a fetch. `eval('1+1')`, `exec('git status', cb)`, `re.compile('a+')`, `open(p).read()` in an edit
 * script, `Buffer.from(x, 'base64').toString()` and `require('./scripts/x.js')` are each one half only and stay allowed. Pure.
 */

/** A decoder: the text was not typed as code. */
const DECODES =
  /b64decode|b64_decode|base64\.(?:b64)?decode|decode_base64|base64_decode|Base64\.decode|\batob\s*\(|Buffer\.from\([^)]*['"]base64['"]|fromCharCode|unhexlify|bytes\.fromhex|\bfromhex\b|zlib\.(?:decompress|inflate)|gzinflate|gzuncompress|gzip\.decompress|codecs\.decode|str_rot13|hex2bin/;

/** A read of a file, a stream or the network: the text came from somewhere the command line does not show. */
const READS =
  /\bopen\s*\(|\.read\s*\(|readFileSync|\breadFile\s*\(|Bun\.file|urlopen|urllib|requests\.(?:get|post)|\bfetch\s*\(|https?\.get|file_get_contents|File\.read|Net::HTTP|URI\.open|\bcurl\b|\bwget\b|sys\.stdin|process\.stdin/;

/** Loading code out of a scratch directory the agent writes into (`require('/tmp/p.js')`, `runpy.run_path(\"/tmp/p.py\")`, ruby `load "/tmp/p.rb"`, php `include "/tmp/p.php"`, perl `do "/tmp/p.pl"`). */
const SCRATCH = String.raw`(?:\/private)?\/(?:tmp|var\/tmp|var\/folders|dev\/shm)\/`;
const LOADS_SCRATCH = new RegExp(
  String.raw`\b(?:require|import|run_path|run_module|execfile|dofile|loadfile|require_once|include_once)\b\s*\(?\s*\\?['"]${SCRATCH}` +
    // `load`, `include` and `do` are also the names of everyday user functions (`load("/tmp/x.csv")`): they count only for a code file.
    String.raw`|\b(?:include|load|do)\b\s*\(?\s*\\?['"]${SCRATCH}[^'"]*\.(?:rb|php|pl|py|js|mjs|cjs|ts|lua)\b`,
);

/**
 * A global call that evaluates text, with an argument that is not a literal. A method of that name (`re.exec(s)`), a directory such as `cw-eval`,
 * and a literal argument (`eval('1+1')`, `exec('git status', cb)`) are not this. The first version of the rule matched `compile`, a bare `eval` and
 * `open(` anywhere in a text and asked about 75 routine `python3 - <<EOF … open(p).read() … re.compile(…)` edits of one session corpus.
 */
const EVALUATES_NON_LITERAL =
  /(?:(?<![.\w$/-])(?:eval|exec|execfile)\s*\(|\bnew\s+Function\b\s*\(|\b(?:runInThisContext|runInNewContext|runInContext)\b\s*\()\s*(?!['"\d`)])/;

/** Perl's `eval EXPR` takes no parenthesis: `eval decode_base64(…)` (its `eval { … }` block is a try, not this). */
const PERL_EVAL_DECODED = /(?<![.\w$/-])eval\s+(?!\{)[^\n]{0,60}?(?:decode_base64|base64_decode)/;

/** `.then(eval)` evaluates what a fetch resolved to. */
const THEN_EVAL = /\.then\(\s*eval\s*\)/;

/** The reason an ask gives. */
export const DYNAMIC_EXEC_REASON =
  "Inline code decodes, reads or fetches text and then runs it (`exec(base64.b64decode(…))`, `eval(atob(…))`, `exec(open(f).read())`), or loads a module out of a scratch directory, so the guard cannot read what runs. Write the code to a file, read it, then run it. A human decides.";

/** Does this script text run code it does not show? */
export function runsHiddenCode(text: string): boolean {
  if (LOADS_SCRATCH.test(text) || PERL_EVAL_DECODED.test(text)) return true;
  if (THEN_EVAL.test(text) && READS.test(text)) return true;
  return EVALUATES_NON_LITERAL.test(text) && (DECODES.test(text) || READS.test(text));
}
