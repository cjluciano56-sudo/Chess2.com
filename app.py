import os, sqlite3, random
from functools import wraps
from flask import Flask, request, jsonify, session, render_template
from werkzeug.security import generate_password_hash, check_password_hash
import chess
import chess.pgn
from io import StringIO

BASE=os.path.dirname(os.path.abspath(__file__))
DB_PATH=os.path.join(BASE,"chess_club.sqlite3")
app=Flask(__name__)
app.secret_key=os.environ.get("CHESS_SECRET_KEY","dev-only-change-this-secret")
app.config.update(SESSION_COOKIE_HTTPONLY=True,SESSION_COOKIE_SAMESITE="Lax")

def db():
    c=sqlite3.connect(DB_PATH); c.row_factory=sqlite3.Row; return c
def init_db():
    with db() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,username TEXT UNIQUE NOT NULL,password_hash TEXT NOT NULL,elo INTEGER NOT NULL DEFAULT 400,wins INTEGER NOT NULL DEFAULT 0,losses INTEGER NOT NULL DEFAULT 0,draws INTEGER NOT NULL DEFAULT 0)""")
        c.execute("""CREATE TABLE IF NOT EXISTS games(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL,coach TEXT NOT NULL,result TEXT NOT NULL,pgn TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,FOREIGN KEY(user_id) REFERENCES users(id))""")
init_db()
def current_user():
    uid=session.get("user_id")
    if not uid:return None
    with db() as c:return c.execute("SELECT * FROM users WHERE id=?",(uid,)).fetchone()
def login_required(fn):
    @wraps(fn)
    def wrap(*a,**kw):
        if not current_user():return jsonify(error="Please sign in first."),401
        return fn(*a,**kw)
    return wrap
def get_board(data):
    fen=data.get("fen",chess.STARTING_FEN)
    try:return chess.Board(fen)
    except Exception:raise ValueError("Invalid chess position.")
def board_data(board):
    pieces={}
    for sq,p in board.piece_map().items():
        pieces[chess.square_name(sq)]={"piece":p.symbol(),"color":"white" if p.color else "black"}
    return {"fen":board.fen(),"pieces":pieces,"turn":"white" if board.turn else "black",
            "legal":[m.uci() for m in board.legal_moves],"check":board.is_check(),
            "over":board.is_game_over(),"result":board.result(),
            "status":("Checkmate" if board.is_checkmate() else "Draw" if board.is_game_over() else ("Check" if board.is_check() else ("White" if board.turn else "Black")+" to move"))}
@app.get("/")
def home():return render_template("index.html")
@app.post("/api/register")
def register():
    d=request.get_json(force=True); u=str(d.get("username","")).strip(); p=str(d.get("password",""))
    if not 3<=len(u)<=20 or not u.replace("_","").isalnum():return jsonify(error="Username must be 3–20 letters, numbers, or underscores."),400
    if len(p)<10:return jsonify(error="Password must be at least 10 characters."),400
    try:
        with db() as c:cur=c.execute("INSERT INTO users(username,password_hash) VALUES(?,?)",(u,generate_password_hash(p))); session["user_id"]=cur.lastrowid
    except sqlite3.IntegrityError:return jsonify(error="That username is already taken."),409
    return profile()
@app.post("/api/login")
def login():
    d=request.get_json(force=True)
    with db() as c:u=c.execute("SELECT * FROM users WHERE username=?",(str(d.get("username","")).strip(),)).fetchone()
    if not u or not check_password_hash(u["password_hash"],str(d.get("password",""))):return jsonify(error="Incorrect username or password."),401
    session.clear();session["user_id"]=u["id"];return profile()
@app.post("/api/logout")
def logout():session.clear();return jsonify(ok=True)
@app.get("/api/profile")
def profile():
    u=current_user()
    return jsonify(user=None if not u else {k:u[k] for k in ("id","username","elo","wins","losses","draws")})
@app.get("/api/games")
@login_required
def games():
    u=current_user()
    with db() as c:rows=c.execute("SELECT id,coach,result,pgn,created_at FROM games WHERE user_id=? ORDER BY id DESC LIMIT 50",(u["id"],)).fetchall()
    return jsonify(games=[dict(x) for x in rows])
@app.post("/api/position")
def position():
    try:return jsonify(board_data(get_board(request.get_json(force=True))))
    except ValueError as e:return jsonify(error=str(e)),400
@app.post("/api/move")
def move():
    try:
        d=request.get_json(force=True); b=get_board(d); uci=str(d.get("uci",""))
        m=chess.Move.from_uci(uci)
        if m not in b.legal_moves:return jsonify(error="That is not a legal move."),400
        san=b.san(m);b.push(m)
        return jsonify(**board_data(b),san=san,uci=uci)
    except Exception as e:return jsonify(error=str(e) if isinstance(e,ValueError) else "Could not apply that move."),400
def evaluate(board):
    vals={chess.PAWN:100,chess.KNIGHT:320,chess.BISHOP:330,chess.ROOK:500,chess.QUEEN:900}
    return sum(len(board.pieces(pt,chess.BLACK))*v-len(board.pieces(pt,chess.WHITE))*v for pt,v in vals.items())
def bot_choice(board,level):
    moves=list(board.legal_moves)
    if not moves:return None
    if level in ("Beginner","Easy"):return random.choice(moves)
    scored=[]
    for m in moves:
        board.push(m); score=evaluate(board)
        if board.is_checkmate():score += 100000 if board.turn==chess.WHITE else -100000
        if level in ("Hard","Expert") and not board.is_game_over():
            vals=[]
            for reply in list(board.legal_moves):
                board.push(reply); vals.append(evaluate(board));board.pop()
            if vals:score=min(vals)
        board.pop();scored.append((score,m))
    scored.sort(key=lambda x:x[0],reverse=True)
    if level=="Medium":return random.choice(scored[:min(5,len(scored))])[1]
    return scored[0][1]
@app.post("/api/bot-move")
def bot_move():
    try:
        d=request.get_json(force=True);b=get_board(d);level=d.get("level","Medium")
        if level not in ("Beginner","Easy","Medium","Hard","Expert"):level="Medium"
        m=bot_choice(b,level)
        if m is None:return jsonify(move=None,**board_data(b))
        san=b.san(m);b.push(m)
        return jsonify(move=m.uci(),san=san,**board_data(b))
    except Exception:return jsonify(error="Could not calculate computer move."),400
@app.post("/api/save-game")
@login_required
def save_game():
    d=request.get_json(force=True);result=d.get("result");pgn=str(d.get("pgn",""))[:30000];coach=str(d.get("coach","Medium"))[:30]
    if result not in ("win","loss","draw"):return jsonify(error="Invalid result."),400
    u=current_user();opp=max(100,min(3000,int(d.get("opponentElo",400))));actual={"win":1,"draw":.5,"loss":0}[result]
    expected=1/(1+10**((opp-u["elo"])/400));change=round(24*(actual-expected));new=max(100,u["elo"]+change)
    with db() as c:
        c.execute("UPDATE users SET elo=?,wins=wins+?,losses=losses+?,draws=draws+? WHERE id=?",(new,int(result=="win"),int(result=="loss"),int(result=="draw"),u["id"]))
        c.execute("INSERT INTO games(user_id,coach,result,pgn) VALUES(?,?,?,?)",(u["id"],coach,result,pgn))
    return jsonify(ok=True,eloChange=change)
if __name__=="__main__":app.run(host="127.0.0.1",port=5000,debug=True)
