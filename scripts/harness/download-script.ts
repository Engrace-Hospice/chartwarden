/**
 * A script that is downloaded and run on the spot (wave 13 part A, B9: R10-ADV-B9). `curl … | bash`, `bash <(curl …)` and `bash -c "$(curl …)"`
 * ask; `source <(curl -s URL)`, `. <(curl …)` and `eval "$(curl -fsSL URL)"` run the same download and were allowed. Only a DOWNLOADER names the
 * case: `eval "$(ssh-agent -s)"`, `eval "$(direnv hook bash)"` and `source <(kubectl completion bash)` are everyday setup lines and stay allowed. Pure.
 */

/** Programs that fetch bytes from the network. */
const DOWNLOADER =
  /(?:^|[|;&(]\s*|\s)(?:curl|wget|fetch|http|https|xh|aria2c|nc|ncat|socat)(?=\s|$)/;

/** The reason a download that is run as a script asks. */
export const DOWNLOAD_SCRIPT_REASON =
  'A shell is handed a script that a download produces (`eval "$(curl …)"`, `source <(curl …)`), so the guard cannot read what runs. Download it to a file, read it, then run it. A human decides.';

/** Does this command line (the inside of a `$( … )` or a `<( … )`) run a downloader? */
export const downloadsScript = (inner: string): boolean => DOWNLOADER.test(inner.trim());

/**
 * Programs that turn text into other text on the way to a shell: a payload the command line does not show (CW-CM-02 hardening).
 * `eval "$(echo Y2F0IC5lbnY= | base64 -d)"`, `sh -c "$(xxd -r -p <<< 6c73)"`, `source <(zcat x.gz)` run what a decoder prints, and the guard
 * reads only what is typed. Only an unambiguous DECODER names the case (`base64 -d`, `xxd -r`, `openssl enc -d`, `rev`, the `*cat`/`gunzip` family):
 * decoding to the screen or to a file (`echo X | base64 -d`) is not refused, and neither is `eval "$(ssh-agent -s)"`.
 */
const DECODER =
  /(?:^|[|;&(<\s])(?:base64\s+(?:-\S+\s+)*(?:-[A-Za-z]*[dD][A-Za-z]*|--decode)|basenc\s[^|;]*(?:-d|--decode)|xxd\s+(?:-\S+\s+)*-[A-Za-z]*r[A-Za-z]*|openssl\s+(?:enc|base64)\b[^|;]*\s-d\b|(?:gzip|bzip2|xz|zstd|lz4|brotli)\s+(?:-\S+\s+)*(?:-[A-Za-z]*d[A-Za-z]*|--decompress|--uncompress)|rev|gunzip|gzcat|zcat|bunzip2|bzcat|xzcat|unxz|zstdcat|unzstd|uudecode|uncompress)(?=\s|$|[|;)])/;

/** The reason a decoded script asks. */
export const DECODE_SCRIPT_REASON =
  'A shell is handed a script that a decoder produces (`eval "$(… | base64 -d)"`, `sh -c "$(xxd -r …)"`, `source <(zcat …)`), so the guard cannot read what runs. Decode it to a file, read it, then run it. A human decides.';

/** Does this command line (the inside of a `$( … )` or a `<( … )`) run a decoder? */
export const decodesScript = (inner: string): boolean => DECODER.test(inner.trim());
