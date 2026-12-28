// Põe o login da equipe num ambiente de exemplo (develop, staging): dono da plataforma e administrador das clínicas de exemplo.
// O mesmo e-mail e senha da tela de envios. Aqui só chega o resumo da senha, em EQUIPE_RESUMO.
// Roda a cada publicação (ortus/deploy/exemplo.sh) e quando a senha muda (esteira/login-da-equipe.sh). Pode repetir.
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ORTUS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ortus');
const pg = createRequire(path.join(ORTUS, 'package.json'))('pg');
const NOME = 'Equipe Ortus';
const CLINICAS = ['Mais Sorriso', 'Mais Sorriso Centro', 'Clínica Bem Estar'];

const { DATABASE_URL, EQUIPE_EMAIL: email, EQUIPE_RESUMO: resumo } = process.env;
if (!email || !/^\$2[aby]\$\d\d\$.{53}$/.test(resumo ?? '')) throw new Error('Falta o login da equipe: rode esteira/login-da-equipe.sh.');
if (!/_(develop|staging|ensaio)$/.test(new URL(DATABASE_URL).pathname)) throw new Error('Isto só roda em banco de exemplo.');

const db = new pg.Client({ connectionString: DATABASE_URL });
await db.connect();
try {
  await db.query('BEGIN');
  let conta = (await db.query('SELECT id, encrypted_password AS resumo FROM auth.users WHERE lower(email) = $1 FOR UPDATE', [email])).rows[0];
  if (!conta) {
    // Id fixo, como o das outras contas de exemplo: recomeçar o banco não cria outra pessoa.
    conta = (await db.query(
      `INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_user_meta_data)
       VALUES (md5($1)::uuid, $1, $2, now(), jsonb_build_object('nome', $3::text)) RETURNING id, encrypted_password AS resumo`, [email, resumo, NOME],
    )).rows[0];
  }
  if (conta.resumo !== resumo) {
    await db.query('UPDATE auth.users SET encrypted_password = $2, banned_until = NULL, updated_at = now() WHERE id = $1', [conta.id, resumo]);
    await db.query('DELETE FROM auth.sessoes WHERE user_id = $1', [conta.id]);
    await db.query('DELETE FROM auth.links WHERE user_id = $1', [conta.id]);
  }
  let perfil = (await db.query('SELECT id FROM public.profissionais WHERE user_id = $1', [conta.id])).rows[0];
  if (!perfil) {
    perfil = (await db.query(
      `INSERT INTO public.profissionais (user_id, nome, cargo, nivel_acesso, is_super_admin, email, precisa_trocar_senha)
       VALUES ($1, $2, 'Equipe', 'admin', true, $3, false) RETURNING id`, [conta.id, NOME, email],
    )).rows[0];
  }
  await db.query(`UPDATE public.profissionais SET nivel_acesso = 'admin', is_super_admin = true, ativo = true, precisa_trocar_senha = false
                   WHERE id = $1 AND (nivel_acesso, is_super_admin, ativo, precisa_trocar_senha) IS DISTINCT FROM ('admin', true, true, false)`, [perfil.id]);
  await db.query(
    `INSERT INTO public.profissionais_clinicas (profissional_id, clinica_id)
     SELECT $1, c.id FROM public.clinicas c WHERE c.nome = ANY ($2)
        AND NOT EXISTS (SELECT 1 FROM public.profissionais_clinicas v WHERE v.profissional_id = $1 AND v.clinica_id = c.id)`, [perfil.id, CLINICAS],
  );
  await db.query('COMMIT');
  console.log(`login da equipe: ${email}`);
} catch (erro) {
  await db.query('ROLLBACK').catch(() => undefined);
  throw erro;
} finally {
  await db.end();
}
