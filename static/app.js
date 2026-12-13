
const $ = id => document.getElementById(id);

const icons = {
  K:"♔", Q:"♕", R:"♖", B:"♗", N:"♘", P:"♙",
  k:"♚", q:"♛", r:"♜", b:"♝", n:"♞", p:"♟"
};

const startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

let fen = startFen;
let turn = "white";
let playerColor = $("playerColor")?.value || "white";
let selected = null;
let legal = [];
let pieces = {};
let flipped = playerColor === "black";
let busy = false;
let history = [];
let finishedSaved = false;
let loggedIn = false;

async function api(path, data, method) {
  const response = await fetch(path, {
    method: method || (data ? "POST" : "GET"),
    headers: data ? {"Content-Type":"application/json"} : {},
    body: data ? JSON.stringify(data) : undefined
  });

  const result = await response.json();
  if (!response.ok) throw Error(result.error || "Request failed");
  return result;
}

function botLevel() {
  return Number($("botElo")?.value || 800);
}

function updateColorButtons() {
  if ($("playerColor")) $("playerColor").value = playerColor;

  $("chooseWhite")?.classList.toggle("active", playerColor === "white");
  $("chooseBlack")?.classList.toggle("active", playerColor === "black");

  if ($("selectedColor")) {
    $("selectedColor").textContent =
      playerColor === "white"
        ? "You are playing as White"
        : "You are playing as Black";
  }
}

function chooseColor(color) {
  if (color !== "white" && color !== "black") return;

  playerColor = color;
  updateColorButtons();
}

$("chooseWhite")?.addEventListener("click", () => chooseColor("white"));
$("chooseBlack")?.addEventListener("click", () => chooseColor("black"));

function statusText() {
  if (history.length) {
    const last = history[history.length - 1];
    if (last.over) return last.status || "Game over";
  }

  if (turn === playerColor) return "Your turn";
  return "Computer's turn";
}

function render() {
  const board = $("board");

  if (board.children.length !== 64) {
    board.replaceChildren();

    for (let i = 0; i < 64; i++) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "square";
      board.appendChild(button);
    }
  }

  const files = flipped ? "hgfedcba" : "abcdefgh";
  const ranks = flipped ? "12345678" : "87654321";

  for (let ri = 0; ri < 8; ri++) {
    for (let fi = 0; fi < 8; fi++) {
      const square = files[fi] + ranks[ri];
      const piece = pieces[square];
      const button = board.children[ri * 8 + fi];

      button.dataset.square = square;
      button.setAttribute("aria-label", square);

      button.className =
        "square " + ((ri + fi) % 2 ? "dark" : "light");

      button.textContent = piece ? icons[piece.piece] : "";

      if (piece) {
        button.classList.add(
          piece.color === "white" ? "white-piece" : "black-piece"
        );
      }

      if (selected === square) {
        button.classList.add("selected");
      }

      const target = legal.some(move =>
        move.slice(0, 2) === selected &&
        move.slice(2, 4) === square
      );

      if (selected && target) {
        button.classList.add(piece ? "capture" : "target");
      }
    }
  }

  $("status").textContent =
    busy ? "Computer is thinking…" : statusText();

  $("moves").innerHTML = "";

  for (let i = 1; i < history.length; i += 2) {
    const li = document.createElement("li");
    li.textContent = Math.ceil(i / 2) + ". " +
      (history[i].san || "") +
      (history[i + 1] ? "  " + history[i + 1].san : "");
    $("moves").appendChild(li);
  }
}

async function loadPosition(nextFen) {
  const result = await api("/api/position", {fen:nextFen});

  fen = result.fen;
  turn = result.turn;
  pieces = result.pieces;
  legal = result.legal;
  selected = null;

  render();
  return result;
}

$("board").addEventListener("click", event => {
  const squareButton = event.target.closest("button.square");
  if (squareButton) tap(squareButton.dataset.square);
});

async function tap(square) {
  if (busy || turn !== playerColor) return;

  const piece = pieces[square];

  if (selected) {
    const move = legal.find(m =>
      m.slice(0, 2) === selected && m.slice(2, 4) === square
    );

    if (move) {
      let uci = move;

      if (move.length === 5) {
        const choice = prompt("Promote to q, r, b, or n?", "q");
        const promotion = ["q", "r", "b", "n"].includes(
          (choice || "q").toLowerCase()
        ) ? (choice || "q").toLowerCase() : "q";

        uci = move.slice(0, 4) + promotion;
      }

      await humanMove(uci);
      return;
    }
  }

  if (piece && piece.color === playerColor) {
    selected = square;
    $("hint").textContent = "Piece selected. Choose a highlighted square.";
  } else {
    selected = null;
    $("hint").textContent = "Select one of your pieces.";
  }

  render();
}

async function humanMove(uci) {
  try {
    const result = await api("/api/move", {fen, uci});

    history.push({...result});
    fen = result.fen;
    turn = result.turn;
    pieces = result.pieces;
    legal = result.legal;
    selected = null;

    render();

    if (result.over) {
      await finishGame(result);
    } else {
      await bot();
    }
  } catch (error) {
    $("hint").textContent = error.message;
  }
}

async function bot() {
  if (busy || turn === playerColor) return;

  busy = true;
  render();
  $("hint").textContent = "Computer is thinking…";

  try {
    const result = await api("/api/bot-move", {
      fen,
      level:botLevel()
    });

    if (result.move) history.push({...result});

    fen = result.fen;
    turn = result.turn;
    pieces = result.pieces;
    legal = result.legal;
    busy = false;

    render();

    if (result.over) {
      await finishGame(result);
    } else {
      $("hint").textContent = "Your turn. Select one of your pieces.";
    }
  } catch (error) {
    busy = false;
    render();
    $("hint").textContent = error.message;
  }
}

function pgnText() {
  return history
    .filter(item => item.san)
    .map(item => item.san)
    .join(" ");
}

async function finishGame(result) {
  if (finishedSaved) return;
  finishedSaved = true;

  let outcome = "draw";

  if (result.result === "1-0") {
    outcome = playerColor === "white" ? "win" : "loss";
  } else if (result.result === "0-1") {
    outcome = playerColor === "black" ? "win" : "loss";
  }

  if (!loggedIn) {
    $("hint").textContent = "Game over. Sign in to save your game.";
    return;
  }

  try {
    const saved = await api("/api/save-game", {
      result:outcome,
      pgn:pgnText(),
      coach:String(botLevel()),
      opponentElo:botLevel()
    });

    $("hint").textContent =
      "Game saved. ELO change: " + saved.eloChange;

    await refreshProfile();
    await refreshGames();
  } catch (error) {
    $("hint").textContent = error.message;
  }
}

async function refreshProfile() {
  try {
    const result = await api("/api/profile");
    loggedIn = !!result.user;

    $("authPanel").querySelectorAll("form").forEach(form => {
      form.classList.toggle("hidden", loggedIn);
    });

    $("logoutBtn").classList.toggle("hidden", !loggedIn);
    $("profilePanel").classList.toggle("hidden", !loggedIn);

    $("accountState").textContent =
      result.user ? result.user.username : "Guest";

    if (result.user) {
      $("pName").textContent = result.user.username;
      $("pElo").textContent = result.user.elo;
      $("pRecord").textContent =
        `${result.user.wins}–${result.user.losses}–${result.user.draws}`;

      if ($("playerRating")) {
        $("playerRating").textContent = result.user.elo;
      }
      if ($("winCount")) {
        $("winCount").textContent = result.user.wins;
      }
      if ($("lossCount")) {
        $("lossCount").textContent = result.user.losses;
      }
      if ($("drawCount")) {
        $("drawCount").textContent = result.user.draws;
      }
    }
  } catch (error) {
    $("authMessage").textContent = error.message;
  }
}

async function refreshGames() {
  if (!loggedIn) return;

  try {
    const result = await api("/api/games");
    $("savedGames").innerHTML = "";

    result.games.forEach(game => {
      const li = document.createElement("li");
      li.textContent =
        `${game.result} vs ${game.coach} · ${game.created_at}`;
      $("savedGames").appendChild(li);
    });
  } catch (error) {
    $("savedGames").textContent = error.message;
  }
}

for (const [id, path] of [
  ["registerForm", "/api/register"],
  ["loginForm", "/api/login"]
]) {
  $(id).addEventListener("submit", async event => {
    event.preventDefault();
    const form = new FormData(event.target);

    try {
      await api(path, {
        username:form.get("username"),
        password:form.get("password")
      });

      $("authMessage").textContent = "Signed in successfully.";
      await refreshProfile();
      await refreshGames();
    } catch (error) {
      $("authMessage").textContent = error.message;
    }
  });
}

$("logoutBtn").onclick = async () => {
  await api("/api/logout", {});
  await refreshProfile();
};

async function startNewGame() {
  try {
    busy = false;
    finishedSaved = false;
    history = [];

    flipped = playerColor === "black";

    const result = await loadPosition(startFen);
    history = [{...result}];

    $("hint").textContent =
      playerColor === "white"
        ? "New game. You are White. Your move!"
        : "New game. You are Black. Computer moves first!";

    if (turn !== playerColor) {
      await bot();
    }
  } catch (error) {
    $("hint").textContent = error.message;
  }
}

$("newGame").onclick = startNewGame;

$("applySettings").onclick = async () => {
  updateColorButtons();
  await startNewGame();
};

$("undo").onclick = async () => {
  if (history.length <= 1 || busy) return;

  history.pop();

  if (history.length > 1) {
    history.pop();
  }

  finishedSaved = false;

  const previousFen = history[history.length - 1].fen;
  await loadPosition(previousFen);
  $("hint").textContent = "Move undone.";
};

$("flip").onclick = () => {
  flipped = !flipped;
  render();
};

$("loadGames").onclick = refreshGames;

(async () => {
  try {
    updateColorButtons();

    const result = await loadPosition(startFen);
    history = [{...result}];

    await refreshProfile();
    await refreshGames();

    $("hint").textContent =
      playerColor === "white"
        ? "Board ready. You are White."
        : "Board ready. You are Black.";

    if (turn !== playerColor) {
      await bot();
    }
  } catch (error) {
    $("status").textContent = "Board could not load";
    $("hint").textContent = error.message;
  }
})();
