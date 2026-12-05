const currentYear = document.querySelector("#current-year");

if (currentYear) currentYear.textContent = new Date().getFullYear();

async function loadServices() {
  const serviceList = document.querySelector("#service-list");
  if (!serviceList) return;

  try {
    const response = await fetch("/api/services");
    if (!response.ok) throw new Error(`Falha ao carregar serviços: ${response.status}`);
    const services = await response.json();

    serviceList.replaceChildren(...services.map((service, index) => {
      const article = document.createElement("article");
      article.className = "service-item";

      const number = document.createElement("span");
      number.className = "service-number";
      number.textContent = String(index + 1).padStart(2, "0");

      const content = document.createElement("div");
      const title = document.createElement("h3");
      title.textContent = service.name;
      const description = document.createElement("p");
      description.textContent = service.description;
      content.append(title, description);

      const price = document.createElement("span");
      price.className = "service-price";
      price.textContent = service.price;

      const arrow = document.createElement("span");
      arrow.className = "service-arrow";
      arrow.setAttribute("aria-hidden", "true");
      arrow.textContent = "↗";

      article.append(number, content, price, arrow);
      return article;
    }));
  } catch (error) {
    console.error(error);
    serviceList.replaceChildren();
    const message = document.createElement("p");
    message.className = "service-status";
    message.textContent = "Não foi possível carregar os serviços. Tente novamente mais tarde.";
    serviceList.append(message);
  }
}

loadServices();
