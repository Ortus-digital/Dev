# Automação do GitHub

O GitHub só lê esta pasta na raiz do repositório. Aqui dentro de `ortus/` ela não roda nada.

```bash
git mv ortus/.github .github
git commit -m "Automação na raiz"
git push origin develop
```

O envio pede uma credencial com a permissão `workflow`. Pelo site também dá: abra cada arquivo,
Editar, e troque o caminho para `.github/workflows/`.

- `workflows/testes.yml`: a cada envio, tipos, lint, regras, API, banco nos Postgres 16 e 17, aplicativo, build e telas.
- `workflows/desktop-windows.yml`: gera o instalador do Windows (variáveis em `ortus/desktop/README.md`).
