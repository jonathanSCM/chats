-- Solo lectura. Ejecutar antes y después sobre la misma copia sin tráfico.
BEGIN READ ONLY;
SELECT 'conversations' AS tabla, count(*) AS filas FROM conversations
UNION ALL SELECT 'messages', count(*) FROM messages
UNION ALL SELECT 'contacts', count(*) FROM contacts
UNION ALL SELECT 'opportunities', count(*) FROM opportunities
UNION ALL SELECT 'whatsapp_connections', count(*) FROM whatsapp_connections
UNION ALL SELECT 'google_calendar_accounts', count(*) FROM google_calendar_accounts
UNION ALL SELECT 'ad_spend_snapshots', count(*) FROM ad_spend_snapshots
UNION ALL SELECT 'meta_attribution_touches', count(*) FROM meta_attribution_touches
ORDER BY tabla;
COMMIT;
