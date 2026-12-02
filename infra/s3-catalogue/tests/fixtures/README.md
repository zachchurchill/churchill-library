`api.zip` is a tiny generated native-Lambda package used only by mocked Terraform
tests. The deployment default points to the application's built `dist/api.zip`.
It must never be used for a real apply.

Regenerate with Python's `zipfile` module, storing `index.js` containing:

```js
exports.handler = async () => ({ statusCode: 200, body: "terraform test fixture" });
```
