# Word parser fixtures

`word-sample.doc` and `word-sample.docx` are the `test01` pair from
[node-word-extractor](https://github.com/morungos/node-word-extractor/tree/develop/__tests__/data).
They contain public sample text, Unicode and tracked changes. Their MIT license is
included in `WORD-EXTRACTOR-LICENSE`. Tests use local files and need no network.

`contact-header.docx` and `empty.docx` are synthetic minimal Open XML ZIP packages
created for this service. The first contains example contact information in a header;
the second has an empty document body. Neither contains real candidate data.
