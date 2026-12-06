import { pieceDescription } from "@tetractoe/rules";
import { PieceIcon } from "./PieceIcon";

interface RulesOverviewScreenProps {
  onBack: () => void;
  onTutorial: () => void;
}

const EXAMPLE_PIECES = [0, 3, 4, 8];
const WINNING_LINE = [2, 11, 6, 15];

export function RulesOverviewScreen({ onBack, onTutorial }: RulesOverviewScreenProps) {
  return (
    <>
      <div className="toolbar">
        <button type="button" className="secondary" onClick={onBack}>
          <span aria-hidden="true">✓</span> Done
        </button>
      </div>

      <section className="join-card tutorial-card" aria-labelledby="rules-heading">
        <h2 id="rules-heading">Rules overview</h2>

        <div className="rules-tutorial-offer">
          <p>Want to learn by doing? The scripted tutorial walks you through a complete win.</p>
          <button type="button" onClick={onTutorial}>
            Play tutorial
          </button>
        </div>

        <p>
          Tetractoe is a four-in-a-line strategy game for two players, based on Quarto. The
          board is a 4×4 grid, and each of the 16 pieces is unique. You place the piece your
          opponent handed you, then choose the next piece to hand back.
        </p>

        <ol className="tutorial-steps">
          <li>
            <h3>The pieces</h3>
            <p>
              Every piece has four binary attributes: color (Light or Dark), size (Small or
              Big), shape (Round or Triangle), and fill (Hollow or Solid). All 16 possible
              combinations appear exactly once.
            </p>
            <ul className="tutorial-piece-list">
              {EXAMPLE_PIECES.map((piece) => (
                <li key={piece}>
                  <PieceIcon piece={piece} size="1.75rem" />
                  <span>{pieceDescription(piece)}</span>
                </li>
              ))}
            </ul>
          </li>

          <li>
            <h3>The opening move</h3>
            <p>
              The first player does not place a piece. They choose one of the 16 pieces and
              hand it to the second player. The second player then places that piece on any
              empty square.
            </p>
          </li>

          <li>
            <h3>Every turn after that</h3>
            <p>
              On your turn, place the piece you were handed on an empty square, then select one
              of the remaining pieces and hand it to your opponent. Placement and handoff happen
              together when you press the send button. You cannot take back a move once it is sent.
            </p>
          </li>

          <li>
            <h3>Winning</h3>
            <p>
              You win when four pieces in a row, column, or diagonal share at least one attribute.
              There are ten winning lines: four rows, four columns, and two diagonals. A line can
              share more than one attribute, but only one shared attribute is needed.
            </p>
            <p>
              In the example below, all four pieces are big, so this row is a winning line on size
              even though the pieces differ in color, shape, and fill.
            </p>
            <div className="tutorial-line" aria-hidden="true">
              {WINNING_LINE.map((piece) => (
                <div className="tutorial-line-piece" key={piece}>
                  <PieceIcon piece={piece} size="2rem" />
                  <span className="tutorial-line-label">{pieceDescription(piece)}</span>
                </div>
              ))}
            </div>
          </li>

          <li>
            <h3>Draws and forfeits</h3>
            <p>
              If all 16 squares are filled and no winning line exists, the game is a draw. Either
              player can also forfeit while the game is active. A forfeit ends the game and counts
              as a loss for the player who forfeits.
            </p>
          </li>

          <li>
            <h3>Play asynchronously</h3>
            <p>
              You do not need to be online at the same time as your opponent. Games are saved and
              updated when you return. The main menu shows whose turn it is, and optional move
              notifications can alert you when your opponent plays or a game ends. After a game ends, the loser
              opens the rematch so the winner does not keep the first-move advantage.
            </p>
          </li>
        </ol>
      </section>
    </>
  );
}
