-- Destrava o login do administrador depois da troca de senha.
UPDATE users SET failed = 0, locked_until = NULL WHERE person_key = 'adm|damiao';
