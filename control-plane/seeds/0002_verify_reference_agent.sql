-- Michael Bell's email and phone were confirmed in the Hetibank system.
UPDATE agents
   SET status = 'verified',
       updated_at = '2026-12-03T06:15:00Z'
 WHERE agent_id = 'michael-bell';
