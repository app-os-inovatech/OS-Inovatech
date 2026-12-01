// GET /api/odoo/status?token=<ODOO_WEBHOOK_TOKEN>
// Diagnóstico sem segredos: o token do GitHub está configurado? o agendador das rotinas bancárias rodou?
const express = require('express');
const crypto = require('crypto');
const { estado } = require('../services/agendadorAutomacoes');

const router = express.Router();

function tokenOk(recebido) {
  const esperado = process.env.ODOO_WEBHOOK_TOKEN;
  if (!esperado || !recebido) return false;
  const a = Buffer.from(String(recebido));
  const b = Buffer.from(esperado);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

router.get('/', (req, res) => {
  if (!tokenOk(req.query.token || req.get('x-webhook-token'))) {
    return res.status(401).json({ error: 'Token inválido' });
  }
  res.json({ githubTokenConfigurado: Boolean(process.env.GITHUB_DISPATCH_TOKEN), agendador: estado });
});

module.exports = router;
