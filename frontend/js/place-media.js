const license4='https://creativecommons.org/licenses/by-sa/4.0/';
export const records=[
  {city:'广州',names:['南越王博物院王墓展区','南越王墓博物馆','西汉南越王博物馆','南越王墓'],file:'nanyue-tomb',label:'南越王博物院王墓展区外观',original:'Site_of_King’s_Tomb,_Nanyue_King_Museum_2025.06-01.jpg',author:'Shujianyang',license:'CC BY-SA 4.0',licenseUrl:license4},
  {city:'广州',names:['陈家祠','陈氏书院','广东民间工艺博物馆','陈家祠堂'],file:'chen-clan',label:'陈家祠建筑外观',original:'Guangzhou_Chen_Clan_Ancestral_Hall.jpg',author:'钉钉',license:'CC BY-SA 4.0',licenseUrl:license4},
  {city:'广州',names:['广州塔','小蛮腰','广州塔小蛮腰'],file:'canton-tower',label:'广州塔夜景',original:'Canton_Tower_at_night_Guangzhou_2024_dllu.jpg',author:'Daniel Lu',license:'CC BY-SA 4.0',licenseUrl:license4},
  {city:'广州',names:['公园前一带午餐','公园前地铁站周边餐饮'],kind:'MEAL',file:'beijing-road-gongyuanqian',label:'公园前附近的北京路步行街',caption:'附近街景',original:'20250222_Street_scene_of_Beijing_Road_01.jpg',author:'Windmemories',license:'CC BY-SA 4.0',licenseUrl:license4},
  {city:'广州',names:['越秀公园与五羊石像','五羊石像','越秀公园'],file:'five-rams',label:'越秀公园五羊石像',original:'Five-Ram_Sculpture_of_Guangzhou.jpg',author:'xiquinhosilva',license:'CC BY 2.0',licenseUrl:'https://creativecommons.org/licenses/by/2.0/'},
  {city:'广州',names:['越秀公园登镇海楼','镇海楼','广州博物馆镇海楼'],file:'zhenhai-tower',label:'越秀公园镇海楼',original:'Zhenhai_Tower,_Yuexiu_Park,_Guangzhou_(9967316355).jpg',author:'Gary Todd',license:'CC0 1.0',licenseUrl:'https://creativecommons.org/publicdomain/zero/1.0/'},
  {city:'广州',names:['沙面岛','沙面','沙面建筑群'],file:'shamian',label:'广州沙面建筑',original:'ShaMianBuildings.JPG',author:'Ricky Chow',license:'CC BY-SA 3.0',licenseUrl:'https://creativecommons.org/licenses/by-sa/3.0/'},
  {city:'广州',names:['荔湾湖公园','荔湾湖公园休息','荔湾湖公园与永庆坊'],file:'liwan-lake',label:'广州荔湾湖公园',original:'China_2012_Guangzhou_(8346477629).jpg',author:'Michael Gwyther-Jones',license:'CC BY 2.0',licenseUrl:'https://creativecommons.org/licenses/by/2.0/'},
  {city:'广州',names:['永庆坊','永庆坊与西关骑楼漫步'],file:'yongqingfang',label:'广州永庆坊',original:'Yongqingfang_1.jpg',author:'钉钉',license:'CC BY-SA 4.0',licenseUrl:license4},
  {city:'杭州',names:['雷峰塔','雷峰夕照','雷峰塔景区'],file:'leifeng',label:'西湖雷峰塔',original:'Leifeng_Pagoda_at_West_Lake_(Xi_Hu),_Hangzhou.jpg',author:'Peter',license:'CC BY 2.0',licenseUrl:'https://creativecommons.org/licenses/by/2.0/'},
  {city:'杭州',names:['浙江省博物馆之江馆','浙江省博物馆之江馆区','浙博之江馆'],file:'zhijiang',label:'浙江省博物馆之江馆区',original:'浙博之江,_2023-09-26_26.jpg',author:'Siyuwj',license:'CC BY-SA 4.0',licenseUrl:license4},
  {city:'杭州',area:'龙井村',kind:'MEAL',file:'longjing-village',label:'杭州龙井村',caption:'附近实景',original:'20260424 Longjing Village.jpg',author:'Windmemories',license:'CC BY-SA 4.0',licenseUrl:license4},
  {city:'杭州',names:['中国丝绸博物馆','中国丝绸博物馆锦绣馆'],file:'silk-museum',label:'中国丝绸博物馆外观',original:'China_Silk_Museum,_2017-11-12_01.jpg',author:'Siyuwj',license:'CC BY-SA 4.0',licenseUrl:license4},
  {city:'北京',names:['中国国家博物馆','国家博物馆'],file:'national-museum',label:'中国国家博物馆外观',original:'National_Museum_of_China_front_facade_2014.jpg',author:'Daniel Case',license:'CC BY-SA 3.0',licenseUrl:'https://creativecommons.org/licenses/by-sa/3.0/'},
  {city:'北京',names:['前门大街','前门步行街'],file:'qianmen-street',label:'北京前门大街实景',original:'Qianmen_Street_1.jpg',author:'poeloq',license:'CC BY 2.0',licenseUrl:'https://creativecommons.org/licenses/by/2.0/'},
];
const plain=value=>String(value ?? '').toWellFormed().trim().replace(/\s+/g,' ');
const key=value=>plain(value).normalize('NFKC').replace(/[\s·・()]/g,'');

const stripParens=value=>String(value || '').replace(/[（(][^）)]*[）)]/g,'').trim();
const genericPhotoName=/就近|一带|周边|尚未|待定|老字号茶楼|特色茶餐|午茶午餐|\bMOCK\b/i;
const mealAreaName=/^([\u3400-\u9fff·]{1,24}?(?:地铁站|步行街|街区|片区|景区|商圈|公园|古镇|村|路|巴扎|桥|广场|大道|大街|巷|胡同|坊|寺|庙|塔|山|湖|江|河|海|湾|岛|滩|门|楼|馆|院|宫|园|城|镇|市场|夜市|码头|口))(?:(?:附近|周边|一带)?(?:特色茶餐|午茶午餐|午餐|晚餐|早餐|用餐|午饭|晚饭|小吃|餐饮|茶歇|休息|小憩|歇脚|自由活动)|(?:附近|周边|一带)(?:餐厅|饭店|美食|茶馆|咖啡馆|咖啡))$/;

function mealArea(stop){
  if(!['MEAL','REST'].includes(stop?.kind))return '';
  const place=stripParens(stop.place?.name);
  const title=stripParens(stop.title);
  const placeMatch=place?mealAreaName.exec(place):null;
  const titleMatch=title?mealAreaName.exec(title):null;
  const area=(place && (genericPhotoName.test(place) || placeMatch)?placeMatch:titleMatch)?.[1];
  if(!area || genericPhotoName.test(area) || /^(某|附近|当地)/.test(area) || (place && place!==area && !genericPhotoName.test(place) && !placeMatch))return '';
  return area;
}

export const canFindPlacePhoto=stop=>['ATTRACTION','REST','PERFORMANCE','MEAL'].includes(stop?.kind)
  && (!genericPhotoName.test(stripParens(stop?.place?.name) || String(stop?.title || '')) || Boolean(mealArea(stop)));

export function photoForPlace(stop,city){
  if(stop?.photo)return stop.photo;
  const cityKey=key(city).replace(/市$/,'');
  const name=key(stop?.title) || key(stop?.place?.name);
  const area=mealArea(stop);
  // A specific title takes precedence over a generic or conflicting POI name.
  const record=records.find(item=>item.city===cityKey && (!item.kind || item.kind===stop?.kind) && (item.area?item.area===area:item.names.includes(name)));
  if(!record)return null;
  return {...record,src:`/js/place-media/${record.file}.jpg`,sourceUrl:`https://commons.wikimedia.org/wiki/File:${encodeURIComponent(record.original)}`};
}

export function placeSearchLinks(stop,city){
  const name=plain(stop?.title) || plain(stop?.place?.name);
  if(!name)return {query:'',links:[]};
  const region=plain(city).replace(/市$/,'');
  const query=Array.from(region && !name.includes(region)?`${region} ${name}`:name).slice(0,120).join('');
  const encoded=encodeURIComponent(query);
  const link=(name,style,initial,caption,url)=>({name,style,initial,caption,url});
  return {query,links:[
    link('小红书','red','小','游玩笔记',`https://www.xiaohongshu.com/search_result?keyword=${encoded}`),
    link('抖音','midnight','抖','实拍短视频',`https://www.douyin.com/search/${encoded}`),
    link('微博','orange','微','动态与活动',`https://s.weibo.com/weibo?q=${encoded}`),
    link('哔哩哔哩','blue','哔','游览视频',`https://search.bilibili.com/all?keyword=${encoded}`),
  ]};
}
