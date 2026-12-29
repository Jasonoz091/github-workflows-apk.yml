const {app,BrowserWindow}=require('electron'),path=require('path');
if(!app.requestSingleInstanceLock())app.quit();
else app.whenReady().then(()=>{
  process.env.CONFIG=path.join(app.getPath('userData'),'config.json');
  require('./server.js');
  const w=new BrowserWindow({width:1100,height:800,autoHideMenuBar:true});
  const url='http://localhost:'+(process.env.PORT||8080);
  w.webContents.on('did-fail-load',()=>setTimeout(()=>w.loadURL(url),500));
  w.loadURL(url);
});
app.on('window-all-closed',()=>app.quit());
