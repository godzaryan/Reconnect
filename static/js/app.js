/* Reconnect — Client Application */
(function(){
"use strict";

const socket = io({transports:['websocket','polling'],reconnection:true,reconnectionDelay:1000});
const EMOJI_DATA = {
  "😀":1,"😂":1,"🤣":1,"😊":1,"😍":1,"🥰":1,"😘":1,"😎":1,"🤩":1,"🥳":1,
  "😇":1,"🤔":1,"🤗":1,"😏":1,"😬":1,"🙄":1,"😴":1,"🤯":1,"😱":1,"😢":1,
  "😭":1,"😤":1,"🤬":1,"👍":1,"👎":1,"👏":1,"🙌":1,"🤝":1,"💪":1,"✌️":1,
  "🤞":1,"👋":1,"🖐️":1,"✋":1,"👊":1,"❤️":1,"🧡":1,"💛":1,"💚":1,"💙":1,
  "💜":1,"🖤":1,"🤍":1,"💯":1,"💥":1,"🔥":1,"⭐":1,"✨":1,"🎉":1,"🎊":1,
  "🎯":1,"🚀":1,"💡":1,"📎":1,"🔗":1,"💬":1,"👀":1,"🫡":1,"🫶":1,"💀":1
};
const AVATAR_COLORS = [
  '#6366f1','#8b5cf6','#a78bfa','#ec4899','#f43f5e','#ef4444',
  '#f97316','#eab308','#22c55e','#14b8a6','#06b6d4','#3b82f6'
];

// --- State ---
const state = {
  me: null,
  currentRoom: 'public',
  onlineUsers: [],
  messages: {},
  unread: {},
  dmRooms: [],
  typingUsers: {},
  replyTo: null,
  editMsg: null,
  darkMode: localStorage.getItem('theme') !== 'light',
  soundOn: localStorage.getItem('sound') !== 'off',
  ctxMsg: null
};

// --- Helpers ---
const $ = s => document.querySelector(s);
const $$ = s => document.querySelectorAll(s);
const el = (tag, cls, html) => { const e = document.createElement(tag); if(cls) e.className = cls; if(html) e.innerHTML = html; return e; };

function hashStr(s){ let h=0; for(let i=0;i<s.length;i++){h=((h<<5)-h)+s.charCodeAt(i);h|=0;} return Math.abs(h); }
function avatarColor(seed){ return AVATAR_COLORS[hashStr(seed) % AVATAR_COLORS.length]; }
function avatarInitials(name){ return name.replace(/[0-9]/g,'').substring(0,2).toUpperCase(); }
function makeAvatar(name, seed, size){
  const d = el('div','avatar'+(size?' avatar-'+size:''));
  d.style.background = avatarColor(seed||name);
  d.textContent = avatarInitials(name);
  return d;
}
function timeAgo(iso){
  const d = new Date(iso), now = new Date(), s = Math.floor((now-d)/1000);
  if(s<60) return 'now';
  if(s<3600) return Math.floor(s/60)+'m ago';
  if(s<86400) return Math.floor(s/3600)+'h ago';
  if(s<604800) return Math.floor(s/86400)+'d ago';
  return d.toLocaleDateString();
}
function escapeHtml(t){ const d=document.createElement('div'); d.textContent=t; return d.innerHTML; }
function linkify(text){
  return text.replace(/(https?:\/\/[^\s<]+)/g,'<a href="$1" target="_blank" rel="noopener">$1</a>');
}
function playSound(){
  if(!state.soundOn) return;
  try{
    const ctx=new(window.AudioContext||window.webkitAudioContext)();
    const o=ctx.createOscillator(),g=ctx.createGain();
    o.connect(g);g.connect(ctx.destination);
    o.frequency.setValueAtTime(830,ctx.currentTime);
    o.frequency.setValueAtTime(1046,ctx.currentTime+0.08);
    g.gain.setValueAtTime(0.15,ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001,ctx.currentTime+0.25);
    o.start(ctx.currentTime);o.stop(ctx.currentTime+0.25);
  }catch(e){}
}
function toast(msg){
  const c=$('#toast-container'), t=el('div','toast',escapeHtml(msg));
  c.appendChild(t);
  setTimeout(()=>{t.classList.add('leaving');setTimeout(()=>t.remove(),300);},3000);
}
function dmRoomKey(uid1,uid2){ return 'dm_'+[uid1,uid2].sort().join('_'); }

// --- Theme ---
function applyTheme(){
  document.documentElement.setAttribute('data-theme', state.darkMode?'dark':'light');
  $('#theme-toggle-btn').textContent = state.darkMode?'🌙':'☀️';
  localStorage.setItem('theme', state.darkMode?'dark':'light');
}

// --- Render Online Users ---
function renderUsers(){
  const ul=$('#user-list'); ul.innerHTML='';
  $('#online-count').textContent = state.onlineUsers.length;
  state.onlineUsers.forEach(u=>{
    const li = el('div','user-item'+(u.user_id===state.me?.user_id?' is-you':''));
    const av = makeAvatar(u.username, u.avatar_seed, 'xs');
    const si = el('span','status-indicator '+u.status); av.appendChild(si);
    const nm = el('span','user-item-name', escapeHtml(u.username)+(u.user_id===state.me?.user_id?' (you)':''));
    li.appendChild(av); li.appendChild(nm);
    if(u.user_id !== state.me?.user_id){
      li.addEventListener('click',()=>openDM(u.user_id, u.username, u.avatar_seed));
    }
    ul.appendChild(li);
  });
  updateSubtitle();
}

// --- Render Messages ---
function renderMessages(room){
  const mc=$('#messages-container');
  const msgs = state.messages[room] || [];
  // Keep welcome block
  const welcome = mc.querySelector('.messages-start');
  mc.innerHTML='';
  if(welcome) mc.appendChild(welcome);

  msgs.forEach(m => mc.appendChild(createMsgEl(m)));
  mc.scrollTop = mc.scrollHeight;
}

function createMsgEl(m){
  if(m._system) return createSystemMsg(m.content);

  const isOwn = m.sender_id === state.me?.user_id;
  const wrap = el('div','message'+(isOwn?' own':''));
  wrap.dataset.msgId = m.id;

  const av = makeAvatar(m.sender_name, m.avatar_seed);
  const si = el('span','status-indicator online'); av.appendChild(si);
  wrap.appendChild(av);

  const body = el('div','message-body');

  // Reply ref
  if(m.reply_to_id && m.reply_to_sender){
    const ref = el('div','message-reply',
      '<span class="message-reply-sender">'+escapeHtml(m.reply_to_sender)+'</span> '+
      escapeHtml(m.reply_to_preview||''));
    ref.addEventListener('click',()=>{
      const t = document.querySelector('[data-msg-id="'+m.reply_to_id+'"]');
      if(t){t.scrollIntoView({behavior:'smooth',block:'center'});t.style.background='var(--accent-glow)';setTimeout(()=>t.style.background='',1500);}
    });
    body.appendChild(ref);
  }

  // Header
  const hdr = el('div','message-header',
    '<span class="message-sender">'+escapeHtml(m.sender_name)+'</span>'+
    '<span class="message-time">'+timeAgo(m.created_at)+'</span>'+
    (m.edited?'<span class="message-edited">(edited)</span>':''));
  body.appendChild(hdr);

  // Content
  if(m.content){
    const ct = el('div','message-content');
    ct.innerHTML = linkify(escapeHtml(m.content));
    body.appendChild(ct);
  }

  // Image
  if(m.message_type==='image' && m.file_url){
    const img = el('img','message-image');
    img.src = m.file_url; img.alt = m.file_name||'image';
    img.addEventListener('click',()=>{$('#lightbox-img').src=m.file_url;$('#lightbox').style.display='flex';});
    body.appendChild(img);
  }
  // File
  if(m.message_type==='file' && m.file_url){
    const a = el('a','message-file','<span class="message-file-icon">📄</span><span class="message-file-name">'+escapeHtml(m.file_name||'file')+'</span>');
    a.href = m.file_url; a.download = m.file_name||'file'; a.target='_blank';
    body.appendChild(a);
  }

  // Reactions
  if(m.reactions && Object.keys(m.reactions).length){
    const rc = el('div','message-reactions');
    Object.entries(m.reactions).forEach(([emoji, users])=>{
      const chip = el('span','reaction-chip'+(users.includes(state.me?.username)?' own':''),
        emoji+' <span class="reaction-count">'+users.length+'</span>');
      chip.title = users.join(', ');
      chip.addEventListener('click',()=>socket.emit('react_message',{message_id:m.id,emoji}));
      rc.appendChild(chip);
    });
    body.appendChild(rc);
  }

  wrap.appendChild(body);

  // Context menu on right-click
  wrap.addEventListener('contextmenu',e=>{e.preventDefault();showCtxMenu(e,m);});
  // Long-press for mobile
  let lp;
  wrap.addEventListener('touchstart',e=>{lp=setTimeout(()=>showCtxMenu(e.touches[0],m),500);});
  wrap.addEventListener('touchend',()=>clearTimeout(lp));
  wrap.addEventListener('touchmove',()=>clearTimeout(lp));

  return wrap;
}

function createSystemMsg(text){
  return el('div','system-message',escapeHtml(text));
}

function appendMessage(room, msg){
  if(!state.messages[room]) state.messages[room]=[];
  state.messages[room].push(msg);
  if(room === state.currentRoom){
    const mc=$('#messages-container');
    const wasBottom = mc.scrollHeight - mc.scrollTop - mc.clientHeight < 80;
    mc.appendChild(createMsgEl(msg));
    if(wasBottom) mc.scrollTop = mc.scrollHeight;
    else $('#new-messages-btn').style.display='block';
  }
}

// --- DM Management ---
function openDM(uid, uname, seed){
  const room = dmRoomKey(state.me.user_id, uid);
  state.currentRoom = room;
  socket.emit('open_private_chat',{user_id:uid});
  // Update UI
  $('#chat-title').innerHTML = '<span style="margin-right:4px">💬</span> '+escapeHtml(uname);
  updateActiveChannel();
  addDmTab(uid, uname, seed, room);
  clearTyping();
  // Clear unread
  state.unread[room]=0;
  renderDmList();
}

function addDmTab(uid, uname, seed, room){
  if(!state.dmRooms.find(d=>d.room===room)){
    state.dmRooms.push({uid,uname,seed,room});
  }
  renderDmList();
}

function renderDmList(){
  const dl=$('#dm-list'); dl.innerHTML='';
  state.dmRooms.forEach(d=>{
    const di = el('div','dm-item'+(d.room===state.currentRoom?' active':''));
    const av = makeAvatar(d.uname, d.seed, 'xs');
    di.appendChild(av);
    const nm = el('span','',escapeHtml(d.uname)); di.appendChild(nm);
    const cnt = state.unread[d.room]||0;
    if(cnt>0){ const b=el('span','unread-badge dm-unread',''+cnt); di.appendChild(b); }
    di.addEventListener('click',()=>openDM(d.uid,d.uname,d.seed));
    dl.appendChild(di);
  });
}

function updateActiveChannel(){
  $$('.channel-item').forEach(c=>c.classList.remove('active'));
  if(state.currentRoom==='public') $('#public-channel-btn').classList.add('active');
  renderDmList();
}

function updateSubtitle(){
  const sub=$('#chat-subtitle');
  if(state.currentRoom==='public') sub.textContent=state.onlineUsers.length+' online';
  else sub.textContent='Direct Message';
}

// --- Context Menu ---
function showCtxMenu(e, msg){
  state.ctxMsg = msg;
  const cm=$('#context-menu');
  const isOwn = msg.sender_id === state.me?.user_id;
  $('#ctx-edit').style.display = isOwn?'flex':'none';
  $('#ctx-delete').style.display = isOwn?'flex':'none';
  cm.style.display='block';
  const x = Math.min((e.clientX||e.pageX), window.innerWidth-170);
  const y = Math.min((e.clientY||e.pageY), window.innerHeight-200);
  cm.style.left=x+'px'; cm.style.top=y+'px';
}

// --- Typing ---
let typingTimer;
function sendTyping(){
  socket.emit('typing',{room:state.currentRoom});
  clearTimeout(typingTimer);
  typingTimer=setTimeout(()=>socket.emit('stop_typing',{room:state.currentRoom}),2000);
}
function clearTyping(){
  state.typingUsers[state.currentRoom]={};
  $('#typing-bar').style.display='none';
}
function updateTypingUI(room){
  if(room!==state.currentRoom)return;
  const users=Object.values(state.typingUsers[room]||{});
  if(!users.length){$('#typing-bar').style.display='none';return;}
  $('#typing-bar').style.display='flex';
  const text = users.length===1?users[0]+' is typing...':users.slice(0,3).join(', ')+' are typing...';
  $('#typing-text').textContent=text;
}

// --- Socket Events ---
socket.on('your_info', data=>{
  state.me = data;
  $('#my-username').textContent = data.username;
  const av=$('#my-avatar'); av.textContent=avatarInitials(data.username);
  av.style.background=avatarColor(data.avatar_seed);
});

socket.on('online_users', users=>{
  state.onlineUsers=users;
  renderUsers();
});

socket.on('message_history', data=>{
  state.messages[data.room]=data.messages;
  if(data.room===state.currentRoom) renderMessages(data.room);
});

socket.on('new_message', msg=>{
  appendMessage(msg.room_key, msg);
  if(msg.room_key!==state.currentRoom && msg.sender_id!==state.me?.user_id){
    state.unread[msg.room_key]=(state.unread[msg.room_key]||0)+1;
    if(msg.room_key==='public'){
      const b=$('#public-unread'); b.textContent=state.unread.public; b.style.display='inline';
    }
    renderDmList();
    playSound();
  }
  if(msg.sender_id!==state.me?.user_id && msg.room_key===state.currentRoom) playSound();
});

socket.on('dm_notification', data=>{
  if(state.currentRoom!==data.room_key){
    const u = state.onlineUsers.find(u=>u.user_id===data.from_user_id);
    addDmTab(data.from_user_id, data.from_username, u?.avatar_seed||'x', data.room_key);
    toast('💬 '+data.from_username+': '+data.preview);
  }
});

socket.on('system_message', data=>{
  const room='public';
  appendMessage(room,{_system:true,content:data.content,created_at:data.timestamp});
});

socket.on('user_typing', data=>{
  if(data.user_id===state.me?.user_id)return;
  if(!state.typingUsers[data.room]) state.typingUsers[data.room]={};
  state.typingUsers[data.room][data.user_id]=data.username;
  updateTypingUI(data.room);
});

socket.on('user_stop_typing', data=>{
  if(state.typingUsers[data.room]) delete state.typingUsers[data.room][data.user_id];
  updateTypingUI(data.room);
});

socket.on('message_edited', data=>{
  const msgs=state.messages[data.room];
  if(msgs){const m=msgs.find(m=>m.id===data.message_id);if(m){m.content=data.content;m.edited=1;}}
  if(data.room===state.currentRoom) renderMessages(data.room);
});

socket.on('message_deleted', data=>{
  const msgs=state.messages[data.room];
  if(msgs){state.messages[data.room]=msgs.filter(m=>m.id!==data.message_id);}
  if(data.room===state.currentRoom) renderMessages(data.room);
});

socket.on('message_reacted', data=>{
  const msgs=state.messages[data.room];
  if(msgs){const m=msgs.find(m=>m.id===data.message_id);if(m)m.reactions=data.reactions;}
  if(data.room===state.currentRoom) renderMessages(data.room);
});

socket.on('error', data=>toast('⚠️ '+data.message));
socket.on('connect',()=>toast('🟢 Connected'));
socket.on('disconnect',()=>toast('🔴 Disconnected — reconnecting...'));

// --- UI Event Handlers ---
// Send message
function sendMessage(){
  const input=$('#message-input');
  const content=input.value.trim();
  if(!content && !state.pendingFile) return;

  if(state.editMsg){
    socket.emit('edit_message',{message_id:state.editMsg.id,content});
    state.editMsg=null;$('#edit-preview').style.display='none';
  } else {
    const payload={content,room:state.currentRoom,message_type:'text'};
    if(state.replyTo){
      payload.reply_to_id=state.replyTo.id;
      payload.reply_to_sender=state.replyTo.sender_name;
      payload.reply_to_preview=state.replyTo.content?.substring(0,100);
      state.replyTo=null;$('#reply-preview').style.display='none';
    }
    socket.emit('send_message',payload);
  }
  input.value='';input.style.height='auto';
  $('#send-btn').disabled=true;
  socket.emit('stop_typing',{room:state.currentRoom});
}

$('#send-btn').addEventListener('click',sendMessage);
$('#message-input').addEventListener('keydown',e=>{
  if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();sendMessage();}
});
$('#message-input').addEventListener('input',function(){
  this.style.height='auto';this.style.height=Math.min(this.scrollHeight,120)+'px';
  $('#send-btn').disabled=!this.value.trim();
  sendTyping();
});

// Public channel
$('#public-channel-btn').addEventListener('click',()=>{
  state.currentRoom='public';
  $('#chat-title').innerHTML='<span class="channel-hash">#</span> Public Chat';
  updateActiveChannel(); renderMessages('public'); clearTyping();
  state.unread.public=0;$('#public-unread').style.display='none';
  updateSubtitle();
});

// Theme toggle
$('#theme-toggle-btn').addEventListener('click',()=>{state.darkMode=!state.darkMode;applyTheme();});
// Sound toggle
$('#sound-toggle-btn').addEventListener('click',()=>{
  state.soundOn=!state.soundOn;
  $('#sound-toggle-btn').textContent=state.soundOn?'🔊':'🔇';
  localStorage.setItem('sound',state.soundOn?'on':'off');
});

// Mobile sidebar
$('#mobile-menu-btn').addEventListener('click',()=>$('#sidebar').classList.add('open'));
$('#sidebar-close-btn').addEventListener('click',()=>$('#sidebar').classList.remove('open'));

// Username change modal
$('#edit-name-btn').addEventListener('click',()=>{
  $('#new-username-input').value=state.me?.username||'';
  $('#username-modal').style.display='flex';
  setTimeout(()=>$('#new-username-input').focus(),100);
});
$('#modal-close-btn').addEventListener('click',()=>$('#username-modal').style.display='none');
$('#modal-cancel-btn').addEventListener('click',()=>$('#username-modal').style.display='none');
$('#modal-save-btn').addEventListener('click',()=>{
  const name=$('#new-username-input').value.trim();
  if(name.length>=2){socket.emit('change_username',{username:name});$('#username-modal').style.display='none';}
});
$('#new-username-input').addEventListener('keydown',e=>{if(e.key==='Enter')$('#modal-save-btn').click();});

// File upload
$('#attach-btn').addEventListener('click',()=>$('#file-input').click());
$('#file-input').addEventListener('change',async function(){
  if(!this.files.length) return;
  const file=this.files[0];
  if(file.size>10*1024*1024){toast('⚠️ File too large (max 10MB)');return;}
  const fd=new FormData(); fd.append('file',file);
  try{
    const res=await fetch('/upload',{method:'POST',body:fd});
    const data=await res.json();
    if(data.error){toast('⚠️ '+data.error);return;}
    socket.emit('send_message',{
      content:'',room:state.currentRoom,
      message_type:data.is_image?'image':'file',
      file_url:data.url, file_name:data.filename
    });
  }catch(e){toast('⚠️ Upload failed');}
  this.value='';
});

// Emoji picker
$('#emoji-btn').addEventListener('click',e=>{
  e.stopPropagation();
  const ep=$('#emoji-picker');
  if(ep.style.display==='none'){
    ep.style.display='flex';
    if(!ep.dataset.loaded){
      const grid=$('#emoji-grid');
      Object.keys(EMOJI_DATA).forEach(em=>{
        const btn=el('button','emoji-item',em);
        btn.addEventListener('click',()=>{
          const input=$('#message-input');
          input.value+=em; input.focus();
          $('#send-btn').disabled=false;
          ep.style.display='none';
        });
        grid.appendChild(btn);
      });
      ep.dataset.loaded='1';
    }
  } else ep.style.display='none';
});

// Context menu actions
$('#ctx-reply').addEventListener('click',()=>{
  if(!state.ctxMsg)return;
  state.replyTo=state.ctxMsg;
  $('#reply-to-name').textContent=state.ctxMsg.sender_name;
  $('#reply-to-text').textContent=state.ctxMsg.content?.substring(0,80)||'📎 File';
  $('#reply-preview').style.display='flex';
  $('#context-menu').style.display='none';
  $('#message-input').focus();
});
$('#ctx-edit').addEventListener('click',()=>{
  if(!state.ctxMsg)return;
  state.editMsg=state.ctxMsg;
  $('#message-input').value=state.ctxMsg.content||'';
  $('#edit-preview').style.display='flex';
  $('#context-menu').style.display='none';
  $('#send-btn').disabled=false;
  $('#message-input').focus();
});
$('#ctx-copy').addEventListener('click',()=>{
  if(state.ctxMsg?.content)navigator.clipboard.writeText(state.ctxMsg.content).then(()=>toast('📋 Copied'));
  $('#context-menu').style.display='none';
});
$('#ctx-delete').addEventListener('click',()=>{
  if(!state.ctxMsg)return;
  socket.emit('delete_message',{message_id:state.ctxMsg.id});
  $('#context-menu').style.display='none';
});
$('#ctx-react').addEventListener('click',e=>{
  const rp=$('#reaction-picker');
  rp.style.display='flex';
  rp.style.left=e.clientX+'px';rp.style.top=(e.clientY-50)+'px';
  $('#context-menu').style.display='none';
});
$$('.reaction-option').forEach(btn=>{
  btn.addEventListener('click',()=>{
    if(state.ctxMsg)socket.emit('react_message',{message_id:state.ctxMsg.id,emoji:btn.dataset.emoji});
    $('#reaction-picker').style.display='none';
  });
});

// Cancel reply/edit
$('#reply-cancel-btn').addEventListener('click',()=>{state.replyTo=null;$('#reply-preview').style.display='none';});
$('#edit-cancel-btn').addEventListener('click',()=>{state.editMsg=null;$('#edit-preview').style.display='none';$('#message-input').value='';});

// Lightbox
$('#lightbox').addEventListener('click',()=>$('#lightbox').style.display='none');
$('#lightbox-close').addEventListener('click',()=>$('#lightbox').style.display='none');

// New messages button
$('#new-messages-btn').addEventListener('click',()=>{
  const mc=$('#messages-container');mc.scrollTop=mc.scrollHeight;
  $('#new-messages-btn').style.display='none';
});
$('#messages-container').addEventListener('scroll',function(){
  if(this.scrollHeight-this.scrollTop-this.clientHeight<40) $('#new-messages-btn').style.display='none';
});

// Close menus on outside click
document.addEventListener('click',e=>{
  if(!e.target.closest('#context-menu')&&!e.target.closest('.message'))$('#context-menu').style.display='none';
  if(!e.target.closest('#emoji-picker')&&!e.target.closest('#emoji-btn'))$('#emoji-picker').style.display='none';
  if(!e.target.closest('#reaction-picker')&&!e.target.closest('#ctx-react'))$('#reaction-picker').style.display='none';
});

// Status selector
$$('.status-dot').forEach(btn=>{
  btn.addEventListener('click',()=>{
    $$('.status-dot').forEach(b=>b.classList.remove('active'));
    btn.classList.add('active');
    socket.emit('set_status',{status:btn.dataset.status});
  });
});

// Init theme
applyTheme();
$('#sound-toggle-btn').textContent=state.soundOn?'🔊':'🔇';

})();
