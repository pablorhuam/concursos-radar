# DOU fixtures

`inlabs-do3-sample.xml` follows the documented Imprensa Nacional INLABS article format
(root `xml`, `article` attributes `pubName`, `artType`, `pubDate`, `artCategory`, `idMateria`,
`pdfPage`, and a `body` with `Identifica`, `Ementa`, `Texto` in CDATA).

It is NOT a captured real sample. The fetch attempt on the build date found that
`https://www.in.gov.br/robots.txt` answers `User-agent: *` and `Disallow: /`, so the pages of
in.gov.br were not downloaded (robots.txt is respected). `inlabs.in.gov.br` rejected the request
without credentials. All names, numbers and texts in the fixture are fictional.
Replace it with a trimmed real sample once an authorized source (INLABS account) exists.
