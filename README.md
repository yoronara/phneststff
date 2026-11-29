# 📱 Phone UI para SillyTavern

Mensagens de celular, chat em grupo, posts no X, posts e stories no Instagram e perfis do Instagram dentro do chat, com foto de perfil de cada personagem e um banco de fotos que o bot sorteia sem repetir.

## Instalação

1. No SillyTavern, abra **Extensões** (ícone de blocos) → **Install extension**.
2. Cole o link deste repositório e salve.
3. O painel aparece em **Extensões → 📱 Phone UI**.

Se você usava regex ou toggles próprios para celular, desative-os para não duplicar.

## Painel

- **Adicionar pessoa**: nome e apelidos. Os apelidos fazem a foto aparecer mesmo quando o bot usa outro nome (ex: "Ghost" para "Simon").
- **Bolinha**: toque para escolher a foto de perfil. Ela é enviada direto para o seu ST.
- **Setinha**: abre as opções da pessoa.
  - **Instagram**: @, nome exibido, bio, posts, seguidores, seguindo, destaques e botão (Follow, Following ou Edit profile).
  - **X / Twitter**: @, nome exibido e seguidores. Pode (e deve) ser diferente do Instagram.
  - **Wallpaper**: a imagem de fundo da tela de bloqueio do celular da pessoa.
  - **Fotos**: adicione várias de uma vez e escreva uma descrição curta de cada uma, de preferência em inglês. Marque **no perfil** nas fotos que já estavam postadas antes da história: elas aparecem no grid. As outras ficam guardadas para o bot postar.
- **Aplicar e recarregar chat**: use depois de editar. O botão fica destacado quando há mudança pendente.
- **Importar / Exportar**: salva e carrega todas as pessoas em um arquivo `.json`. Bom para backup ou para levar para outro ST.
- **Instruções e lembrete**: a extensão já ensina o bot a usar os comandos. A profundidade controla onde isso entra no prompt.

## Comandos

O bot usa estes comandos sozinho. Você também pode escrever nas suas mensagens.

### SMS

```
[[sms:Nome|Today 07:52]]
:: mensagem recebida
>> mensagem enviada
[[/sms]]
```

`<<` também funciona no lugar de `::`.

### Chat em grupo

```
[[grupo:Nome do grupo|4 members]]
@Nome: mensagem de alguém do grupo
>> mensagem enviada
[[/grupo]]
```

`group` e `gc` também funcionam no lugar de `grupo`.

Regras para SMS e grupo: uma mensagem por linha, **sem linha em branco** dentro do bloco, e uma linha em branco antes e depois.

### Post no X

```
[[x:Nome|2m|texto do post|12 likes, 3 reposts, 1 reply, 400 views, 2 bookmarks]]
```

Os números são opcionais. Sem eles, a extensão gera números que combinam com o tamanho da conta.

### Post no Instagram

```
[[post:Nome|legenda|200 likes, 4 comments]]
```

A foto é sorteada entre as fotos da pessoa que ainda não foram postadas no chat. Antes de cada resposta, o bot fica sabendo qual foto vai sair, para a legenda combinar. A foto fica gravada na mensagem e não muda.

### Story

```
[[story:Nome|texto por cima]]
```

### Perfil do Instagram

```
[[ig:Nome]]
```

O grid mostra primeiro os posts feitos no chat e depois as fotos marcadas como "no perfil". O número de posts sobe junto. Se você apagar a mensagem ou trocar de swipe, o post sai do feed.

### Tela de bloqueio (iPhone)

```
[[lock:Nome|07:52|Monday, 25 November]]
♪ Nome da música — Artista
! Ana: you up?
! Instagram: leo liked your photo
! Missed call: Mãe
[[/lock]]
```

A linha `♪` (música tocando) e as linhas `!` (notificações) são opcionais. A notificação pode vir de uma pessoa do painel (aparece com a foto dela) ou de um app: Instagram, X, Messages, WhatsApp, Spotify, Mail, Gmail, Phone, Missed call, Calendar, Discord, Tinder. O wallpaper é o da pessoa dona do celular, escolhido no painel.

### Resgate

Se o bot esquecer o comando e escrever a conversa assim:

```
Nome · Today 07:53
mensagem
outra mensagem
Delivered
```

a extensão transforma em card de SMS do mesmo jeito.

## Exemplo para testar

Cole numa mensagem, trocando os nomes pelos dos seus personagens:

```
[[sms:Ana|Today 07:52]]
:: you up?
>> no
[[/sms]]

[[grupo:squad|3 members]]
@Ana: who's coming tonight
@Leo: me
>> maybe
[[/grupo]]

[[x:Ana|2m|coffee first, people later|8 likes]]

[[post:Ana|sunday reset|120 likes, 4 comments]]

[[story:Leo|gym at 6am]]

[[ig:Ana]]

[[lock:Ana|07:52|Monday, 25 November]]
♪ Song — Artist
! Leo: you up?
[[/lock]]
```

## Observações

- Nomes que não estão no painel aparecem com a inicial no lugar da foto.
- As fotos ficam na pasta `user/images/PhoneUI` do seu ST. O arquivo exportado guarda só o caminho delas, não as imagens.
- As aspas dentro dos cards ficam na cor normal do texto, e não na cor de fala do tema.
