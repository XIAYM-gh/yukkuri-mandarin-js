import { digitToChinese } from "./digit-to-chinese.js";

const SYMBOL = { "+": "加", "=": "等于", "#": "井" };

function isNum(char) {
  return char && char.length === 1 && char >= "0" && char <= "9";
}

export function preProcess(sentence) {
  const result = [];
  let numBasket = [];

  for (let i = 0; i < sentence.length; i++) {
    const char = sentence[i];
    const nextIdx = i + 1;

    if (isNum(char)) {
      numBasket.push(char);
    } else {
      const replaced = SYMBOL[char] ?? char;
      if (numBasket.length) {
        if (replaced === " " || replaced === "%") {
          numBasket.push(replaced);
          result.push(digitToChinese(numBasket.join("")));
          numBasket = [];
        } else if (
          replaced === "." &&
          nextIdx < sentence.length &&
          isNum(sentence[nextIdx])
        ) {
          numBasket.push(replaced);
        } else {
          result.push(digitToChinese(numBasket.join("")));
          numBasket = [];
          result.push(replaced);
        }
      } else {
        result.push(replaced);
      }
    }
  }

  if (numBasket.length) {
    result.push(digitToChinese(numBasket.join("")));
  }

  return result.join("");
}
