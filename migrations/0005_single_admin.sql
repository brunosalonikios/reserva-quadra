-- Só o Damião é administrador. Apaga contas de administrador criadas pelo login antigo.
DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE person_key LIKE 'adm|%' AND person_key <> 'adm|damiao');
DELETE FROM push_subscriptions WHERE user_id IN (SELECT id FROM users WHERE person_key LIKE 'adm|%' AND person_key <> 'adm|damiao');
DELETE FROM watches WHERE user_id IN (SELECT id FROM users WHERE person_key LIKE 'adm|%' AND person_key <> 'adm|damiao');
DELETE FROM users WHERE person_key LIKE 'adm|%' AND person_key <> 'adm|damiao';
UPDATE users SET is_admin = 0 WHERE person_key NOT LIKE 'adm|%';
