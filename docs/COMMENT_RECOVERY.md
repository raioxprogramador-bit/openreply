# Recuperação manual de comentários

Na lista **Campanhas**, use **Sincronizar comentários** em uma campanha ativa.
A confirmação autoriza mensagens e respostas públicas conforme a configuração
salva da campanha. Apenas OWNER/ADMIN do workspace pode executar a ação.
Não é necessário desligar/ligar a campanha. Nenhum disparo ocorre ao abrir a página.

## Escopo e limites

- Busca os últimos **7 dias**, incluindo comentários anteriores à ativação.
  A janela também é verificada pelo worker ao processar cada item recuperado.
- Usa o provedor da conta existente (Meta ou Zernio), a fila BullMQ e os limites
  de envio já aplicados pelo worker. É necessário ter Redis e worker disponíveis.
- Enfileira até **30 comentários por solicitação**, no total da campanha.
  Aguarde o processamento e repita para recuperar outro lote.
- Lê até **800 comentários por publicação**. Campanhas “qualquer publicação”
  verificam somente as **10 mais recentes**. Campanhas de publicação específica
  também consultam as cópias de anúncio já conhecidas pelos webhooks.
  Não é uma importação ilimitada do histórico.
- Ignora palavras que não correspondem, o próprio autor da conta, comentários sem
  data/autor válidos, respostas já dadas pelo dono da conta e qualquer comentário
  com tentativa registrada nessa campanha, inclusive falhas/envios incertos.
  Não é uma ferramenta de reenvio de falhas.
- O job é restrito à campanha selecionada, não a outras campanhas sobre o post.
  As proteções duráveis existentes continuam impedindo repetir uma entrega.
- “Na fila” não significa “entregue”. Confira os registros de envio. Falha da
  consulta pode deixar um lote parcial já na fila; não é feita reversão.
- Comentários ocultados ou não disponibilizados pelo Instagram podem não aparecer.
  Comentários anteriores a 7 dias não são elegíveis para a primeira DM.

## Contratos utilizados

`POST /api/automations/[id]/sync-comments`, corpo `{ "confirmed": true }`.
Sessão, papel e workspace são verificados no servidor. Uma lease Redis evita
consultas simultâneas por campanha. Respostas retornam contadores, sem tokens
ou mensagens de erro brutas do provedor. Não há migração de banco.

Fonte do limite de 7 dias:
https://developers.facebook.com/documentation/instagram-platform/private-replies

## Verificação

Testes com provedores, banco e fila simulados cobrem autorização, confirmação,
isolamento, filtros, lote máximo, falha parcial, escopo do worker e expiração.
Nenhum teste deve contatar Instagram/Redis/banco reais ou enviar mensagens.
Publicação e verificação visual/integrada em ambiente isolado são etapas separadas.
