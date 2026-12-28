/**
 * HOW LONG THE SAME WORDS ARE THE SAME PRESS (slice 153).
 *
 * A client presses Send, the server does it, and the answer is lost on its way back:
 * a train goes into a tunnel. The page says that nobody answered, and they press
 * again. Within this time the same words are taken for that second press and answered
 * with what the first one made (`findSentRequest`, `saidAlready`); after it, for
 * somebody who has the same to say once more.
 *
 * Long enough for a tunnel and a person who tries three times, short enough that
 * nobody waits it out.
 *
 * WHAT IT DOES NOT SEE: a request the agency has renamed, edited or moved between the
 * two presses no longer has the same words in the same project, so the second press makes
 * a second one. Accepted: it takes somebody at the agency within that same minute, both
 * requests are then in front of them, and words the client has changed themselves are
 * never swallowed.
 */
export const SAME_PRESS_MS = 10 * 60_000;

/**
 * HOW FAR THE FILES OF ONE PRESS CAN BE BEHIND ITS WORDS (`replyWithPortalFiles`): the
 * words are written, the agency is told, the files are hung on the task. Each waits some
 * seconds for a lock, the three together about a minute at the very most. What the person
 * said longer before their files is something they had said already, not what the files
 * went with: their next "Yes" may answer a question asked since.
 *
 * WHAT IT COSTS, and for each of them an answer has to be lost first:
 *
 *  · words that got through minutes before their files stand there twice, when somebody
 *    has said something since or they are ten minutes old: the smaller harm;
 *  · a "Yes" to a question asked since is not written, when it goes with files that an
 *    earlier press had sent alone, and the same word was said less than two minutes
 *    before those: the greater harm, of somebody who does all of that.
 */
export const ONE_PRESS_MS = 2 * 60_000;
